import { execFile, ChildProcess } from 'child_process';
import { readdir } from 'fs/promises';
import path from 'path';
import { createLogger } from '@/lib/logger';
import { ProcessingError } from '@/lib/errors';
import { config } from '@/lib/config';

// Unlike ffprobe-static (which exports `{ path: string }`), ffmpeg-static's
// default export IS the path string itself — or `null` on a platform/arch
// with no prebuilt binary available. Mixing these two shapes up is a common
// bug — double-check this if the ffmpeg-static major version ever changes.
import ffmpegPath from 'ffmpeg-static';

const logger = createLogger('video-processing');

const FFMPEG_TIMEOUT_MS = 300_000; // 300s — a hard ceiling on any single ffmpeg invocation.

/**
 * `FFMPEG_PATH` env var takes precedence (useful for platforms where the
 * `ffmpeg-static` prebuilt binary doesn't ship a matching arch, e.g. some
 * ARM/serverless targets) and otherwise falls back to the resolved
 * `ffmpeg-static` binary path. Throws a clear startup-time error if neither
 * is available, rather than letting `execFile` fail later with a confusing
 * "path is null" style error deep inside a job.
 */
function resolveFfmpegPath(): string {
  const resolved = process.env.FFMPEG_PATH || ffmpegPath;
  if (!resolved) {
    throw new ProcessingError(
      'No ffmpeg binary available: ffmpeg-static has no prebuilt binary for this platform/arch, and FFMPEG_PATH is not set.'
    );
  }
  return resolved;
}

/**
 * Runs an ffmpeg command with an explicit hard timeout. `execFile`'s own
 * `timeout` option sends SIGTERM on expiry, which is normally sufficient,
 * but we additionally guard with our own timer + explicit `kill()` so a
 * misbehaving/ignoring child process can't outlive the caller's patience,
 * and so we can attach a clear, typed error (`ProcessingError`) rather than
 * letting a raw `ExecException` escape this module.
 */
function runFfmpeg(args: string[], label: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const ffmpegBin = resolveFfmpegPath();
    logger.info({ label, args }, 'Starting ffmpeg command');

    let timedOut = false;
    let child: ChildProcess;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, FFMPEG_TIMEOUT_MS);

    child = execFile(
      ffmpegBin,
      args,
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 1024 * 1024 * 32 },
      (err, stdout, stderr) => {
        clearTimeout(timer);

        if (err) {
          if (timedOut) {
            logger.error({ label }, `ffmpeg command "${label}" exceeded ${FFMPEG_TIMEOUT_MS}ms and was killed`);
            reject(new ProcessingError(`Video processing step "${label}" timed out.`));
            return;
          }

          logger.error({ err, label, stderr }, `ffmpeg command "${label}" failed`);
          reject(new ProcessingError(`Video processing step "${label}" failed.`));
          return;
        }

        resolve({ stdout, stderr });
      }
    );
  });
}

/** A single extracted frame plus the timestamp (in seconds) it was sampled at. */
export interface ExtractedFrame {
  path: string;
  timestampSec: number;
}

/**
 * Extracts frames from `videoPath` at a fixed sampling interval (NOT
 * scene-change detection — every `intervalSec` seconds, deterministically)
 * and writes them as JPEGs into `tmpDir`. `maxFrames` is a hard cost/
 * resource ceiling enforced via `-frames:v` — ffmpeg will never be asked to
 * emit more than this many files, regardless of video length.
 *
 * Fixed-interval sampling (rather than scene-change detection) is used
 * because the downstream vision pipeline needs a genuinely dense,
 * timestamped view of the recording — scene-change detection can silently
 * skip long stretches of a video with no detected "scene" boundary even if
 * meaningful UI activity (scrolling, hover states, partial transitions) is
 * happening throughout. Because sampling is at a fixed interval, frame `i`
 * (0-indexed) always occurred at `i * intervalSec` seconds — no need to
 * parse ffmpeg's `showinfo` stderr output for real timestamps.
 *
 * Returns the sorted list of `{ path, timestampSec }` for the frame files
 * actually produced. This function only runs ffmpeg and reads the
 * resulting directory listing — it does not read frame bytes into memory,
 * and it does not clean up `tmpDir`; that's the caller's responsibility.
 */
export async function extractKeyframes(
  videoPath: string,
  tmpDir: string,
  options?: { intervalSec?: number; maxFrames?: number }
): Promise<ExtractedFrame[]> {
  const intervalSec = options?.intervalSec ?? config.FRAME_SAMPLE_INTERVAL_SEC;
  const maxFrames = options?.maxFrames ?? config.MAX_FRAMES_PER_JOB;
  const outputPattern = path.join(tmpDir, 'frame-%03d.jpg');

  const args = [
    '-y',
    '-i',
    videoPath,
    '-vf',
    `fps=1/${intervalSec}`,
    '-frames:v',
    String(maxFrames),
    outputPattern,
  ];

  try {
    await runFfmpeg(args, 'extractKeyframes');
  } catch (err) {
    logger.error({ err, videoPath, tmpDir }, 'Keyframe extraction failed');
    throw err;
  }

  let frames = await readKeyframeFiles(tmpDir, intervalSec);

  if (frames.length === 0) {
    // A video shorter than one sampling interval is a normal input, not an
    // error — but zero frames would leave the downstream vision LLM call
    // with nothing to analyze. Fall back to grabbing a single frame from
    // the very start of the video so the pipeline always has at least one
    // image to work with.
    logger.info(
      { videoPath, intervalSec },
      'Video shorter than one sampling interval; falling back to a single frame at t=0'
    );
    await runFfmpeg(
      ['-y', '-i', videoPath, '-vf', "select='eq(n,0)'", '-frames:v', '1', outputPattern],
      'extractKeyframesFallback'
    );
    frames = await readKeyframeFiles(tmpDir, intervalSec);
  }

  logger.info(
    { videoPath, frameCount: frames.length, intervalSec, maxFrames },
    'Keyframe extraction complete'
  );

  return frames;
}

async function readKeyframeFiles(tmpDir: string, intervalSec: number): Promise<ExtractedFrame[]> {
  const entries = await readdir(tmpDir);
  return entries
    .filter((name) => /^frame-(\d+)\.jpg$/.test(name))
    .sort()
    .map((name, index) => ({
      path: path.join(tmpDir, name),
      timestampSec: index * intervalSec,
    }));
}
