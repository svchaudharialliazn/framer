import fs from 'fs';
import path from 'path';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { extractKeyframes } from '@/lib/video-processing';

/**
 * DA8: the one test in this suite that deliberately does NOT mock ffmpeg —
 * it invokes the real `ffmpeg-static` binary against a real synthetic video
 * fixture. Run `node tests/fixtures/generate-sample-video.js` once (or via
 * `npm run test:smoke`, which depends on it existing) before running this
 * file; it is intentionally excluded from the default `npm test` run via
 * jest.config.js's `testPathIgnorePatterns` since real ffmpeg invocation is
 * much slower than the fully-mocked unit tests.
 */
jest.setTimeout(60_000);

const FIXTURE_PATH = path.join(__dirname, '..', 'fixtures', 'sample-video.mp4');
const fixtureExists = fs.existsSync(FIXTURE_PATH);

const describeOrSkip = fixtureExists ? describe : describe.skip;

if (!fixtureExists) {
  // eslint-disable-next-line no-console
  console.warn(
    `SKIPPING video-processing-smoke tests: fixture not found at ${FIXTURE_PATH}. ` +
      'Run `node tests/fixtures/generate-sample-video.js` (requires `npm install` to have been run) to generate it.'
  );
}

describeOrSkip('video-processing (real ffmpeg smoke test)', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'reframe-smoke-'));
  });

  afterAll(async () => {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('extractKeyframes resolves with at least one real, non-empty frame file', async () => {
    const frames = await extractKeyframes(FIXTURE_PATH, tmpDir, { maxFrames: 10 });

    expect(frames.length).toBeGreaterThanOrEqual(1);

    for (const frame of frames) {
      expect(fs.existsSync(frame.path)).toBe(true);
      expect(fs.statSync(frame.path).size).toBeGreaterThan(0);
    }
  }, 60_000);

  it('never returns more frames than the maxFrames cap, even against a 3s test video', async () => {
    const capDir = await mkdtemp(path.join(tmpdir(), 'reframe-smoke-cap-'));
    try {
      const frames = await extractKeyframes(FIXTURE_PATH, capDir, { maxFrames: 2 });

      expect(frames.length).toBeLessThanOrEqual(2);
    } finally {
      await rm(capDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('assigns monotonically non-decreasing timestamps spaced by the sampling interval', async () => {
    const intervalDir = await mkdtemp(path.join(tmpdir(), 'reframe-smoke-interval-'));
    try {
      const intervalSec = 0.5;
      const frames = await extractKeyframes(FIXTURE_PATH, intervalDir, { intervalSec, maxFrames: 10 });

      for (let i = 0; i < frames.length; i++) {
        expect(frames[i].timestampSec).toBeCloseTo(i * intervalSec, 5);
      }
    } finally {
      await rm(intervalDir, { recursive: true, force: true });
    }
  }, 60_000);
});

if (!fixtureExists) {
  it.skip(
    'video-processing-smoke tests were skipped: tests/fixtures/sample-video.mp4 does not exist. ' +
      'Run `node tests/fixtures/generate-sample-video.js` to generate it (requires npm install first).',
    () => {}
  );
}
