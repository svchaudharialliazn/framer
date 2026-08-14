#!/usr/bin/env node
/**
 * Generates `tests/fixtures/sample-video.mp4`: a synthetic 3-second
 * test-pattern video with a synthetic sine-wave audio track, produced
 * entirely by ffmpeg's own `lavfi` virtual input devices (`testsrc` for
 * video, `sine` for audio) — no external asset is needed at all.
 *
 * This is a plain Node script (not TypeScript) so it can be run directly via
 * `node tests/fixtures/generate-sample-video.js` without a build step, e.g.
 * as a one-time setup step before running the DA8 ffmpeg smoke test
 * (tests/integration/video-processing-smoke.test.ts). It is idempotent: if
 * the fixture already exists, it does nothing (delete the file first to
 * force regeneration).
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const OUTPUT_PATH = path.join(__dirname, 'sample-video.mp4');

function main() {
  if (fs.existsSync(OUTPUT_PATH)) {
    console.log(`Fixture already exists at ${OUTPUT_PATH}; skipping generation.`);
    return;
  }

  let ffmpegPath;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ffmpegPath = require('ffmpeg-static');
  } catch (err) {
    console.error(
      'Could not resolve the "ffmpeg-static" package. Has `npm install` been run in this project?'
    );
    throw err;
  }

  if (!ffmpegPath) {
    throw new Error('ffmpeg-static did not resolve to a binary path for this platform.');
  }

  const args = [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=3:size=320x240:rate=10',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=1000:duration=3',
    '-shortest',
    OUTPUT_PATH,
  ];

  console.log(`Running: ${ffmpegPath} ${args.join(' ')}`);
  execFileSync(ffmpegPath, args, { stdio: 'inherit' });
  console.log(`Generated fixture at ${OUTPUT_PATH}`);
}

main();
