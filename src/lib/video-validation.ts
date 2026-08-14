import { execFile } from 'child_process';
import { promisify } from 'util';
import { writeFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
// ffprobe-static has no bundled types; its default export is `{ path: string }`
// pointing at the platform-appropriate prebuilt ffprobe binary.
// @ts-expect-error -- no type declarations shipped for this package
import ffprobeStatic from 'ffprobe-static';
import { config } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { UploadValidationError } from '@/lib/errors';

const logger = createLogger('video-validation');
const execFileAsync = promisify(execFile);

const ALLOWED_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);

const FFPROBE_TIMEOUT_MS = 10_000;

/**
 * `FFPROBE_PATH` env var takes precedence (useful for platforms where the
 * `ffprobe-static` prebuilt binary doesn't ship a matching arch, e.g. some
 * ARM/serverless targets) and otherwise falls back to the resolved
 * `ffprobe-static` binary path.
 */
function resolveFfprobePath(): string {
  return process.env.FFPROBE_PATH || ffprobeStatic.path;
}

interface FfprobeFormatOutput {
  format?: {
    duration?: string;
  };
}

/**
 * Runs ffprobe against a temp-file copy of `buffer` and returns the parsed
 * video duration in seconds. ffprobe needs a real file path (it can't
 * usefully read an arbitrary in-memory buffer via stdin for this kind of
 * metadata probe), so we write the buffer to a randomly-named file in the OS
 * temp dir, probe it, and always clean the temp file up in `finally`.
 */
async function probeDurationSec(buffer: Buffer): Promise<number> {
  const tmpFilePath = path.join(tmpdir(), `reframe-upload-${randomUUID()}`);

  try {
    await writeFile(tmpFilePath, buffer);

    const ffprobePath = resolveFfprobePath();
    const { stdout } = await execFileAsync(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', tmpFilePath],
      { timeout: FFPROBE_TIMEOUT_MS }
    );

    const parsed = JSON.parse(stdout) as FfprobeFormatOutput;
    const durationSec = Number(parsed.format?.duration);

    if (!Number.isFinite(durationSec) || durationSec < 0) {
      throw new Error(`ffprobe returned unparseable duration: ${parsed.format?.duration}`);
    }

    return durationSec;
  } finally {
    await unlink(tmpFilePath).catch((err) => {
      logger.warn({ err, tmpFilePath }, 'Failed to clean up temp file after ffprobe');
    });
  }
}

/**
 * Validates an uploaded video buffer BEFORE any R2 write or DB row creation:
 * size limit, mime-type allowlist, and (via ffprobe) duration against the
 * free-tier cap. Returns the probed duration on success so the caller can
 * persist it without re-probing.
 */
export async function validateVideoFile(
  buffer: Buffer,
  mimeType: string
): Promise<{ durationSec: number }> {
  const maxBytes = config.MAX_UPLOAD_SIZE_MB * 1024 * 1024;
  if (buffer.length > maxBytes) {
    logger.warn(
      { sizeBytes: buffer.length, maxBytes },
      'Rejected upload: file exceeds max upload size'
    );
    throw new UploadValidationError(
      `File exceeds the maximum upload size of ${config.MAX_UPLOAD_SIZE_MB}MB.`,
      'FILE_TOO_LARGE'
    );
  }

  if (!mimeType.startsWith('video/') || !ALLOWED_MIME_TYPES.has(mimeType)) {
    logger.warn({ mimeType }, 'Rejected upload: unsupported mime type');
    throw new UploadValidationError(
      `Unsupported file type "${mimeType}". Supported types: ${Array.from(ALLOWED_MIME_TYPES).join(', ')}.`,
      'INVALID_FILE_TYPE'
    );
  }

  let durationSec: number;
  try {
    logger.info({ mimeType, sizeBytes: buffer.length }, 'Probing video duration via ffprobe');
    durationSec = await probeDurationSec(buffer);
  } catch (err) {
    // Treat an unparseable/unprobeable file as invalid input rather than
    // letting the request crash on an ffprobe failure or timeout.
    logger.warn({ err, mimeType }, 'ffprobe failed or timed out; treating file as invalid');
    throw new UploadValidationError('Could not read video metadata', 'INVALID_FILE_TYPE');
  }

  if (durationSec > config.FREE_TIER_MAX_VIDEO_SECONDS) {
    logger.warn(
      { durationSec, maxSeconds: config.FREE_TIER_MAX_VIDEO_SECONDS },
      'Rejected upload: video duration exceeds free-tier limit'
    );
    throw new UploadValidationError(
      `Video duration (${Math.round(durationSec)}s) exceeds the free-tier limit of ${config.FREE_TIER_MAX_VIDEO_SECONDS}s.`,
      'DURATION_EXCEEDED'
    );
  }

  logger.info({ durationSec }, 'Video passed validation');
  return { durationSec };
}
