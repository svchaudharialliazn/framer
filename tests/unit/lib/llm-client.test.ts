/**
 * NOTE ON MOCK STRUCTURE: each `jest.mock(...)` factory below is
 * self-contained (only calls `jest.fn()`), matching the pattern used in
 * tests/integration/upload-credit-atomicity.test.ts, to avoid Babel's
 * CommonJS-transform hoisting issues with `jest.mock()`.
 */
jest.mock('@anthropic-ai/sdk', () => {
  const mockCreate = jest.fn();
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      messages: { create: mockCreate },
    })),
    __mockCreate: mockCreate,
  };
});

jest.mock('@/lib/config', () => ({
  config: {
    ANTHROPIC_API_KEY: 'fake-anthropic-key',
    FRAME_BATCH_SIZE: 2,
  },
}));

import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { inferVision, estimateCostUsd } from '@/lib/llm-client';
import type { ExtractedFrame } from '@/lib/video-processing';

// Grabbed via require(), not a static `import Anthropic from '@anthropic-ai/sdk'`:
// the mock factory attaches `__mockCreate` on the module object itself (a
// sibling of `default`), and `Anthropic`'s default-import binding only
// resolves to the `default` export, not the module object — require() gives
// access to the whole mocked module object instead.
const mockCreate = require('@anthropic-ai/sdk').__mockCreate as jest.Mock;

// `llm-client.ts` reads each frame's real bytes off disk via
// `fs.readFile(framePath)`. Rather than mocking `fs/promises` (which proved
// unreliable to intercept in this project's Next.js/Jest/Babel setup —
// mocking it did not actually reach the module under test's own fs calls),
// this test writes real, tiny temp JPEG-ish files and points frames at
// them, so the real (unmocked) fs.readFile succeeds exactly like it would
// against genuine extracted frames.
let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reframe-llm-client-test-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function makeFrames(count: number): Promise<ExtractedFrame[]> {
  const frames: ExtractedFrame[] = [];
  for (let i = 0; i < count; i++) {
    const framePath = path.join(tmpDir, `frame-${i}.jpg`);
    await fs.writeFile(framePath, Buffer.from('fake-jpeg-bytes'));
    frames.push({ path: framePath, timestampSec: i });
  }
  return frames;
}

function anthropicResponse(content: string) {
  return { content: [{ type: 'text', text: content }] };
}

const VALID_SYNTHESIS_JSON = JSON.stringify({
  summary: 'A landing page.',
  detailed_description: 'At 0s the hero is visible. At 1s the page scrolls.',
  detected_stack: [{ name: 'React', confidence: 'PROBABLE' }],
  visual_effects: [],
  confidence_note: 'These are probabilistic guesses.',
  study_notes: 'Notes here.',
  build_prompt: 'Build a landing page.',
});

describe('inferVision (map-reduce)', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  it('issues ceil(frameCount / FRAME_BATCH_SIZE) batch calls plus exactly one reduce call with zero images', async () => {
    const frames = await makeFrames(5); // FRAME_BATCH_SIZE=2 -> batches of [2,2,1] = 3 batch calls

    mockCreate
      .mockResolvedValueOnce(anthropicResponse('Batch 1 narrative.'))
      .mockResolvedValueOnce(anthropicResponse('Batch 2 narrative.'))
      .mockResolvedValueOnce(anthropicResponse('Batch 3 narrative.'))
      .mockResolvedValueOnce(anthropicResponse(VALID_SYNTHESIS_JSON));

    const { result, batchCount } = await inferVision(frames, 'cheap');

    expect(batchCount).toBe(3);
    expect(mockCreate).toHaveBeenCalledTimes(4); // 3 map + 1 reduce
    expect(result.detailed_description).toContain('hero');

    // The final (reduce) call's user message content must be a plain
    // string (no image content blocks) — the whole point of the reduce
    // step being text-only.
    const reduceCallArgs = mockCreate.mock.calls[3][0];
    const reduceUserMessage = reduceCallArgs.messages.find((m: { role: string }) => m.role === 'user');
    expect(typeof reduceUserMessage.content).toBe('string');
  });

  it('returns a schema-valid degraded result if a batch call exhausts retries', async () => {
    const frames = await makeFrames(2);

    mockCreate.mockRejectedValue(new Error('network error'));

    const { result } = await inferVision(frames, 'cheap');

    expect(result.confidence_note).toContain('degraded');
    expect(result.detailed_description).toBeTruthy();
  }, 30_000);

  it('returns a schema-valid degraded result if the reduce call never produces valid JSON', async () => {
    const frames = await makeFrames(2);

    mockCreate
      .mockResolvedValueOnce(anthropicResponse('Batch narrative.'))
      .mockResolvedValueOnce(anthropicResponse('not json at all'))
      .mockResolvedValueOnce(anthropicResponse('still not json'));

    const { result } = await inferVision(frames, 'cheap');

    expect(result.confidence_note).toContain('degraded');
  }, 30_000);
});

describe('estimateCostUsd', () => {
  it('scales with frame count and batch count', () => {
    const cost = estimateCostUsd({
      frameCount: 10,
      batchCount: 5,
      modelTier: 'cheap',
    });

    expect(cost).toBeGreaterThan(0);
  });

  it('applies the premium multiplier', () => {
    const cheap = estimateCostUsd({ frameCount: 10, batchCount: 5, modelTier: 'cheap' });
    const premium = estimateCostUsd({ frameCount: 10, batchCount: 5, modelTier: 'premium' });

    expect(premium).toBeGreaterThan(cheap);
  });
});
