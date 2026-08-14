import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Job as BullJob } from 'bullmq';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { getPresignedDownloadUrl } from '@/lib/r2';
import { extractKeyframes } from '@/lib/video-processing';
import { inferVision, estimateCostUsd } from '@/lib/llm-client';
import { applyAttribution } from '@/lib/attribution';
import { AppError } from '@/lib/errors';

const logger = createLogger('worker-processor');

// How long we're willing to wait on the R2 presigned-URL fetch (the actual
// video download) before giving up. Mirrors the 90s ceiling other lib
// modules (e.g. `src/lib/r2.ts`) apply to their own R2 operations.
const VIDEO_DOWNLOAD_TIMEOUT_MS = 90_000;

// Distinctive substring of the degraded-result `confidence_note` produced by
// `buildDegradedResult()` in `src/lib/llm-client.ts` (verified by reading
// that file directly rather than guessing): the full string is
// "Analysis could not be completed reliably; this is a degraded/incomplete
// result." — matching on "degraded/incomplete result" is specific enough to
// not collide with a legitimate, successfully-parsed confidence note while
// still being robust to the surrounding sentence wording changing slightly.
const DEGRADED_CONFIDENCE_NOTE_MARKER = 'degraded/incomplete result';

async function downloadVideo(videoKey: string, destPath: string): Promise<void> {
  const url = await getPresignedDownloadUrl(videoKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIDEO_DOWNLOAD_TIMEOUT_MS);

  try {
    const response = await fetch(url, { signal: controller.signal });

    if (!response.ok) {
      throw new Error(`Video download failed with HTTP status ${response.status}`);
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    await fs.writeFile(destPath, bytes);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves a client-safe error code + message pair for the terminal
 * "failed" write from whatever was thrown by the pipeline. `AppError`
 * subclasses carry their own structured `errorCode`; anything else collapses
 * to a generic code with just the bare message (never a raw stack trace).
 */
function resolveFailureDetails(err: unknown): { errorCode: string; errorMessage: string } {
  if (err instanceof AppError) {
    return { errorCode: err.errorCode, errorMessage: err.message };
  }

  return {
    errorCode: 'PROCESSING_ERROR',
    errorMessage: err instanceof Error ? err.message : 'Unknown processing error',
  };
}

/**
 * BullMQ job processor for the `analyze-video` queue. Loads the
 * corresponding `Job` row, runs the full extract → transcribe → infer →
 * attribute pipeline, and writes the terminal result back to Postgres.
 *
 * IDEMPOTENCY: BullMQ has at-least-once delivery. If the process crashes
 * after the terminal DB write succeeds but before the BullMQ job is acked,
 * this function will be invoked again for the same logical job. The
 * `Job.processingGeneration` counter guards against that: we capture its
 * value when we start, and the terminal write (success OR failure) is a
 * `updateMany` that requires `processingGeneration` to still equal the
 * captured value while incrementing it. If a redelivered/duplicate attempt
 * loses that race, its `updateMany` matches zero rows and we skip the write
 * rather than double-applying it. The expensive work upstream of that write
 * (LLM calls, ffmpeg, etc.) MAY still run twice across two redelivered
 * attempts in a true crash-and-retry scenario — that's an accepted one-time
 * cost duplication, not a correctness bug. What must never happen is the DB
 * ending up double-written or corrupted, and the guarded update prevents
 * exactly that.
 */
export async function processJob(bullJob: BullJob<{ jobId: string }>): Promise<void> {
  const { jobId } = bullJob.data;
  const log = logger.child({ jobId });

  const job = await prisma.job.findUniqueOrThrow({
    where: { id: jobId },
    include: { user: { select: { tier: true } } },
  });
  const startGeneration = job.processingGeneration;

  // Cheapest possible short-circuit: if a previous delivery already drove
  // this job to a terminal state, there is nothing left to do — bail out
  // before even starting FFmpeg/network work.
  if (job.status === 'done' || job.status === 'failed') {
    log.info({ status: job.status }, 'Job already in a terminal state; skipping stale redelivery');
    return;
  }

  await prisma.job.update({ where: { id: jobId }, data: { status: 'processing' } });

  const tmpDir = path.join(os.tmpdir(), 'reframe-' + jobId);
  await fs.mkdir(tmpDir, { recursive: true });

  try {
    log.info({ videoKey: job.videoKey }, 'Downloading video from R2');
    const videoPath = path.join(tmpDir, 'video.mp4');
    await downloadVideo(job.videoKey, videoPath);

    log.info('Extracting keyframes');
    const frames = await extractKeyframes(videoPath, tmpDir);

    log.info({ frameCount: frames.length }, 'Running map-reduce vision inference');
    const { result: visionResult, batchCount } = await inferVision(frames, 'cheap');
    const isDegraded = visionResult.confidence_note.includes(DEGRADED_CONFIDENCE_NOTE_MARKER);
    if (isDegraded) {
      log.warn('Vision inference returned a degraded result');
    }

    const finalResult = applyAttribution(visionResult, job.user.tier as 'free' | 'pro');

    // Placeholder heuristic cost estimate reused as the "actual" cost, since
    // there is no real per-token/usage-based billing reconciliation from
    // Claude available yet. Replace with real usage data if/when that
    // becomes available.
    const actualCostUsd = estimateCostUsd({
      frameCount: frames.length,
      batchCount,
      modelTier: 'cheap',
    });

    const updateResult = await prisma.job.updateMany({
      where: { id: jobId, processingGeneration: startGeneration },
      data: {
        status: 'done',
        result: finalResult as unknown as Prisma.InputJsonValue,
        actualCostUsd,
        processingGeneration: { increment: 1 },
        completedAt: new Date(),
        errorCode: isDegraded ? 'DEGRADED_LLM_RESPONSE' : null,
        errorMessage: null,
      },
    });

    if (updateResult.count === 0) {
      log.info('Duplicate job delivery detected, skipping redundant write');
      return;
    }

    log.info('Job completed successfully');
  } catch (err) {
    log.error({ err }, 'Job processing failed');

    const { errorCode, errorMessage } = resolveFailureDetails(err);

    const updateResult = await prisma.job.updateMany({
      where: { id: jobId, processingGeneration: startGeneration },
      data: {
        status: 'failed',
        errorCode,
        errorMessage,
        processingGeneration: { increment: 1 },
        completedAt: new Date(),
      },
    });

    if (updateResult.count === 0) {
      log.info('Duplicate delivery, write already applied by another attempt');
    }

    // Re-throw so BullMQ sees this job as failed and applies its own
    // retry/backoff policy (or moves it to a terminal failed state once
    // attempts are exhausted) — swallowing this would make BullMQ think the
    // job succeeded.
    throw err;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}
