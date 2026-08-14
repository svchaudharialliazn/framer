import fs from 'fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { config } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { VisionResultSchema, type VisionResult } from '@/lib/validation';
import type { ExtractedFrame } from '@/lib/video-processing';

const logger = createLogger('llm-client');

const anthropicClient = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });

const LLM_TIMEOUT_MS = 180_000;

// Sequential backoff delays (ms) between retry attempts, for up to 2 total
// attempts on 429/5xx. Shared by both map (batch) and reduce (synthesis)
// calls via callWithRetryAndBreaker.
const RETRY_DELAYS_MS = [3_000, 15_000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length;

// Anthropic vision-capable model IDs. "cheap" is the smaller/faster model
// used for the free tier; "premium" is a genuinely more capable model
// (unlike the old Groq setup, where premium was inert and identical to
// cheap) — it's still unreachable in practice today because
// FEATURE_PAYMENTS_ENABLED gates premium-tier access elsewhere in the app,
// but the constant itself is correct and ready for when payments ships.
// Double-check these against Anthropic's current model catalog if they're
// ever suspected stale — same "verify identifiers before trusting them"
// discipline this file already applied to the old Groq model names.
const MODEL_CHEAP = 'claude-haiku-4-5-20251001';
const MODEL_PREMIUM = 'claude-sonnet-5';

function resolveModel(modelTier: 'cheap' | 'premium'): string {
  return modelTier === 'premium' ? MODEL_PREMIUM : MODEL_CHEAP;
}

// --- Rough cost-estimation constants (for budgeting/spend-ceiling checks
// only — these are NOT meant to reconcile against actual Claude billing.
// Anthropic's per-token pricing differs fundamentally from Groq's
// tokenomics, so these are recalibrated rough anchors, not a precise port
// of the old Groq numbers.) ---
const COST_PER_FRAME_USD_CHEAP = 0.0008; // ~image-token cost at Haiku input pricing
const COST_PER_BATCH_CALL_OVERHEAD_USD = 0.0003; // fixed per-map-call prompt-token overhead
const PREMIUM_COST_MULTIPLIER = 10; // deliberately conservative budgeting ceiling, not a precise
                                     // Sonnet-5-vs-Haiku-4.5 per-token ratio

/**
 * Rough heuristic cost estimate in USD for a single `inferVision` call
 * (all its batch/map calls plus the one reduce/synthesis call), used for
 * pre-flight budgeting / spend-ceiling checks elsewhere in the pipeline.
 * Deliberately simplistic — not a substitute for real billing
 * reconciliation.
 */
export function estimateCostUsd(params: {
  frameCount: number;
  batchCount: number;
  modelTier: 'cheap' | 'premium';
}): number {
  const { frameCount, batchCount, modelTier } = params;

  const baseCost = frameCount * COST_PER_FRAME_USD_CHEAP + batchCount * COST_PER_BATCH_CALL_OVERHEAD_USD;

  return modelTier === 'premium' ? baseCost * PREMIUM_COST_MULTIPLIER : baseCost;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`LLM operation "${operation}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    promise
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function extractStatusCode(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const maybeStatus =
      (err as { status?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
    if (typeof maybeStatus === 'number') {
      return maybeStatus;
    }
  }
  return undefined;
}

function isRetryableError(status: number | undefined): boolean {
  if (status === undefined) return true; // network/timeout — worth one retry
  return status === 429 || (status >= 500 && status < 600);
}

// --- Circuit breaker: simple module-level state, no generic abstraction. ---
// If 5 consecutive failures occur within a 60s rolling window, the breaker
// trips and stays open (rejecting immediately, no API call) for 30s. Shared
// across both batch (map) and synthesis (reduce) calls — a degraded
// provider should trip the breaker regardless of which call type hit it,
// since both hit the same underlying service.
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_FAILURE_WINDOW_MS = 60_000;
const CIRCUIT_OPEN_DURATION_MS = 30_000;

let consecutiveFailures = 0;
let lastFailureTimestamp = 0;
let breakerOpenUntil = 0;

function isCircuitOpen(): boolean {
  return Date.now() < breakerOpenUntil;
}

function recordFailure(): void {
  const now = Date.now();

  // Outside the rolling window, past failures no longer count toward the
  // consecutive-failure streak.
  if (now - lastFailureTimestamp > CIRCUIT_FAILURE_WINDOW_MS) {
    consecutiveFailures = 0;
  }

  consecutiveFailures += 1;
  lastFailureTimestamp = now;

  if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    breakerOpenUntil = now + CIRCUIT_OPEN_DURATION_MS;
    logger.error(
      { consecutiveFailures, breakerOpenUntil },
      'Circuit breaker tripped: too many consecutive LLM failures; opening circuit'
    );
  }
}

function recordSuccess(): void {
  consecutiveFailures = 0;
}

/**
 * Shared retry-loop + circuit-breaker wrapper around a single Claude call
 * (`makeCall`), used by both the map (per-batch vision) step and the reduce
 * (synthesis) step below. Retries up to MAX_ATTEMPTS on a retryable error,
 * checks the shared circuit breaker before attempting at all, and records
 * success/failure against that same shared breaker regardless of which call
 * type invoked it.
 */
async function callWithRetryAndBreaker<T>(
  makeCall: () => Promise<T>,
  label: string
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (isCircuitOpen()) {
    logger.error({ label, breakerOpenUntil }, 'Circuit breaker is open; skipping call');
    return { ok: false };
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const value = await makeCall();
      recordSuccess();
      return { ok: true, value };
    } catch (err) {
      const status = extractStatusCode(err);
      const isLastAttempt = attempt === MAX_ATTEMPTS;

      if (!isRetryableError(status) || isLastAttempt) {
        recordFailure();
        logger.error({ err, label, attempt, status }, 'Call failed and will not be retried further');
        return { ok: false };
      }

      const delayMs = RETRY_DELAYS_MS[attempt - 1];
      logger.warn({ err, label, attempt, status, delayMs }, 'Call failed with a transient error; retrying after backoff');
      await sleep(delayMs);
    }
  }

  return { ok: false };
}

/** Builds a synthetic degraded VisionResult that always satisfies VisionResultSchema. */
function buildDegradedResult(reason: string): VisionResult {
  const degraded: VisionResult = {
    summary: `Analysis could not be completed. ${reason}`,
    detailed_description: 'A detailed scene-by-scene description could not be generated.',
    detected_stack: [],
    visual_effects: [],
    confidence_note:
      'Analysis could not be completed reliably; this is a degraded/incomplete result.',
    study_notes: `Analysis could not be completed reliably. ${reason}`,
    build_prompt: '',
  };

  // Defensive: guarantee this literally satisfies the schema rather than
  // trusting the object literal above stays in sync with the schema forever.
  const parsed = VisionResultSchema.safeParse(degraded);
  if (parsed.success) {
    return parsed.data;
  }

  // Should be unreachable, but fall back to the rawest possible valid shape
  // rather than throwing from inside the "always safe" fallback path.
  return {
    summary: 'Analysis could not be completed.',
    detailed_description: 'A detailed scene-by-scene description could not be generated.',
    detected_stack: [],
    visual_effects: [],
    confidence_note:
      'Analysis could not be completed reliably; this is a degraded/incomplete result.',
    study_notes: 'Analysis could not be completed reliably.',
    build_prompt: '',
  };
}

const BATCH_SYSTEM_PROMPT = `You are looking at a small, chronologically-ordered batch of frames extracted from a screen recording of a website. Each frame is labeled with the timestamp (in seconds) it was captured at.

Describe, in chronological order, exactly what is visible in these frames: layout, visible text, UI elements, scroll position, and anything that changed between consecutive frames (scrolling, clicks, hover states, transitions, animations). Reference the given timestamps explicitly.

Do NOT infer technology stack or name visual "effects" here — that inference happens later from your plain description. Just describe what is seen, as a short chronological narrative in plain text (no JSON, no markdown headers). Be specific and concrete rather than generic.`;

const SYNTHESIS_SYSTEM_PROMPT = `You are given a chronological sequence of short narrative descriptions, each covering a specific time range of a screen recording of a website. Each narrative was produced by looking only at that time range's frames.

Your job is to (a) synthesize these narratives into a single coherent chronological account, and (b) INFER the likely technology stack and visual effects used to build the site. This is inference from visual evidence only — you did not see the source code — so EVERY entry in "detected_stack" and EVERY entry in "visual_effects" must be framed as PROBABLE, never as a definitive/certain claim. Never state or imply certainty about what technology was used.

Return ONLY a single JSON object with EXACTLY these keys, and no others:
- "summary": string — a short plain-language summary of what the site appears to be/do.
- "detailed_description": string — a thorough, markdown-formatted, chronological walkthrough of what happens on screen across the ENTIRE recording, referencing approximate timestamps drawn from the narratives you were given. Cover scrolling, clicks, transitions, and layout changes in the order they occur. This should be more granular and blow-by-blow than "study_notes" below — it is the primary detailed record of what was seen.
- "detected_stack": array of objects, each exactly { "name": string, "confidence": "PROBABLE" }. The "confidence" field must always be the literal string "PROBABLE".
- "visual_effects": array of objects, each exactly { "name": string, "probability": "PROBABLE" }. The "probability" field must always be the literal string "PROBABLE".
- "confidence_note": string — explicitly explain that the above inferences are probabilistic, based only on visual evidence, and not a certain determination of the actual implementation.
- "study_notes": string — markdown-formatted structured notes on what the frames reveal (layout, interactions, apparent design system, notable UI patterns, etc). Higher-level and more structural than "detailed_description".
- "build_prompt": string — a complete, ready-to-paste prompt that another AI coding tool could use to attempt to recreate the site, based on what was observed.

Do not wrap the JSON in markdown code fences. Do not include any commentary, explanation, or text outside the JSON object. Return ONLY the JSON object.`;

function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

async function buildImageContentPart(
  framePath: string
): Promise<{ type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }> {
  const bytes = await fs.readFile(framePath);
  const base64 = bytes.toString('base64');
  return {
    type: 'image' as const,
    source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: base64 },
  };
}

function extractText(content: Anthropic.Messages.ContentBlock[]): string {
  return content
    .filter((block): block is Anthropic.Messages.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/**
 * One "map" call: sends a single small batch of frames (interleaving each
 * frame's image with a `Frame at {timestampSec}s:` text label so the model
 * can correlate timestamps to specific images) and returns the raw
 * plain-text narrative the model produced for that batch (undefined if the
 * model returned no content).
 *
 * Deliberately NOT JSON — batch calls just describe what's seen; only the
 * final reduce/synthesis call needs to produce schema-conforming JSON, so
 * batch calls avoid the schema-validation-retry overhead entirely.
 */
async function callVisionBatch(batch: ExtractedFrame[], model: string): Promise<string | undefined> {
  const contentParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }
  > = [];

  for (const frame of batch) {
    contentParts.push({ type: 'text', text: `Frame at ${frame.timestampSec}s:` });
    contentParts.push(await buildImageContentPart(frame.path));
  }

  const response = await withTimeout(
    anthropicClient.messages.create({
      model,
      max_tokens: 2048,
      system: BATCH_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: contentParts }],
      temperature: 0.2,
    }),
    LLM_TIMEOUT_MS,
    'inferVisionBatch'
  );

  const text = extractText(response.content);
  return text.length > 0 ? text : undefined;
}

/**
 * One "reduce" call: combines all batch narratives (each with its covered
 * time range) into the final, schema-conforming `VisionResult` JSON.
 */
async function callSynthesis(
  batchNarratives: Array<{ startSec: number; endSec: number; narrative: string }>,
  model: string,
  extraInstruction?: string
): Promise<string | undefined> {
  const narrativeText = batchNarratives
    .map((b) => `[${b.startSec}s–${b.endSec}s]\n${b.narrative}`)
    .join('\n\n');

  const userTextParts = [`Chronological visual narratives from the recording:\n\n${narrativeText}`];

  if (extraInstruction) {
    userTextParts.push(extraInstruction);
  }

  const response = await withTimeout(
    anthropicClient.messages.create({
      model,
      max_tokens: 4096,
      system: SYNTHESIS_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userTextParts.join('\n\n') }],
      temperature: 0.2,
    }),
    LLM_TIMEOUT_MS,
    'inferVisionSynthesis'
  );

  const text = extractText(response.content);
  return text.length > 0 ? text : undefined;
}

function chunkFrames(frames: ExtractedFrame[], batchSize: number): ExtractedFrame[][] {
  const batches: ExtractedFrame[][] = [];
  for (let i = 0; i < frames.length; i += batchSize) {
    batches.push(frames.slice(i, i + batchSize));
  }
  return batches;
}

/**
 * Runs the full map-reduce vision-analysis pipeline against Claude: batches
 * `frames` into groups of `config.FRAME_BATCH_SIZE` (a config default, NOT
 * a value assumed to match Claude's real per-request image limit — that
 * limit is unverified as of this writing and must be checked against real
 * API behavior; see the module-level comment on `MODEL_CHEAP` for the
 * broader "verify identifiers before trusting them" caveat and treat this
 * batch size the same way), maps each batch to a plain-text narrative via
 * `callVisionBatch`, then reduces all narratives into the final
 * `VisionResult` via `callSynthesis`.
 *
 * This function is designed to NEVER throw to its caller — on any
 * unrecoverable failure (a map batch exhausting retries, or the reduce step
 * exhausting retries/schema-validation) it returns a synthetic
 * degraded-but-schema-valid `VisionResult` so the job can be marked "done"
 * (with the caller flagging it as degraded) rather than "failed".
 *
 * If ANY batch call fails, the whole job degrades immediately rather than
 * silently splicing a placeholder into an otherwise-complete narrative —
 * consistent with this module's existing all-or-nothing degradation
 * philosophy (see buildDegradedResult).
 */
export async function inferVision(
  frames: ExtractedFrame[],
  modelTier: 'cheap' | 'premium' = 'cheap'
): Promise<{ result: VisionResult; batchCount: number }> {
  const model = resolveModel(modelTier);
  const batches = chunkFrames(frames, config.FRAME_BATCH_SIZE);

  logger.info(
    { frameCount: frames.length, batchCount: batches.length, batchSize: config.FRAME_BATCH_SIZE, model, modelTier },
    'Starting map-reduce vision inference'
  );

  const batchNarratives: Array<{ startSec: number; endSec: number; narrative: string }> = [];

  for (const batch of batches) {
    const outcome = await callWithRetryAndBreaker(() => callVisionBatch(batch, model), 'visionBatch');

    if (!outcome.ok || outcome.value === undefined) {
      logger.error({ model, batchStart: batch[0]?.timestampSec }, 'A vision batch call failed; degrading whole job');
      return {
        result: buildDegradedResult('The vision analysis call failed after retries.'),
        batchCount: batches.length,
      };
    }

    batchNarratives.push({
      startSec: batch[0]?.timestampSec ?? 0,
      endSec: batch[batch.length - 1]?.timestampSec ?? 0,
      narrative: outcome.value,
    });
  }

  const firstOutcome = await callWithRetryAndBreaker(
    () => callSynthesis(batchNarratives, model),
    'visionSynthesis'
  );

  if (!firstOutcome.ok || firstOutcome.value === undefined) {
    return {
      result: buildDegradedResult('The vision synthesis call failed after retries.'),
      batchCount: batches.length,
    };
  }

  const firstAttemptJson = stripCodeFences(firstOutcome.value);
  const firstParse = VisionResultSchema.safeParse(safeJsonParse(firstAttemptJson));

  if (firstParse.success) {
    logger.info({ model }, 'Vision synthesis succeeded and passed schema validation');
    return { result: firstParse.data, batchCount: batches.length };
  }

  logger.warn(
    { model, issues: firstParse.error.issues },
    'Vision synthesis response failed schema validation; retrying once with a stricter instruction'
  );

  const retryOutcome = await callWithRetryAndBreaker(
    () =>
      callSynthesis(
        batchNarratives,
        model,
        'Return ONLY valid JSON, no markdown, no commentary.'
      ),
    'visionSynthesisRetry'
  );

  if (retryOutcome.ok && retryOutcome.value !== undefined) {
    const retryJson = stripCodeFences(retryOutcome.value);
    const retryParse = VisionResultSchema.safeParse(safeJsonParse(retryJson));

    if (retryParse.success) {
      logger.info({ model }, 'Vision synthesis validation retry succeeded');
      return { result: retryParse.data, batchCount: batches.length };
    }

    logger.error(
      { model, issues: retryParse.error.issues },
      'Vision synthesis response failed schema validation again after retry; returning degraded fallback'
    );
  }

  return {
    result: buildDegradedResult('The vision model did not return a validly-structured response.'),
    batchCount: batches.length,
  };
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
