import fs from 'fs/promises';
import path from 'path';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { createLogger } from '@/lib/logger';
import { UploadValidationError } from '@/lib/errors';
import { config } from '@/lib/config';
import { downloadVideoViaYtDlp } from '@/lib/yt-dlp';

const logger = createLogger('video-source');

const HEAD_TIMEOUT_MS = 5_000;
const DIRECT_FETCH_TIMEOUT_MS = 60_000;

const DIRECT_FILE_EXTENSIONS = new Set(['.mp4', '.webm', '.mov']);

/**
 * Best-effort detection of whether `videoUrl` points directly at a video
 * file (fetchable as-is) versus a hosted-link page (YouTube, Vimeo, etc)
 * that needs yt-dlp to resolve into an actual video file. Tries a HEAD
 * request first; if the host doesn't support HEAD or blocks it, falls back
 * to sniffing the URL's file extension.
 */
async function isDirectVideoFile(videoUrl: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEAD_TIMEOUT_MS);

    try {
      const response = await fetch(videoUrl, { method: 'HEAD', signal: controller.signal });
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.startsWith('video/')) {
        return true;
      }
      if (response.ok) {
        // A successful HEAD with a non-video content-type (e.g. text/html)
        // is a page, not a direct file — treat as a hosted link.
        return false;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    logger.warn({ err, videoUrl }, 'HEAD request failed or was blocked; falling back to extension sniffing');
  }

  const extension = path.extname(new URL(videoUrl).pathname).toLowerCase();
  return DIRECT_FILE_EXTENSIONS.has(extension);
}

/** Best-effort mime type from a direct-file URL's extension, for the fetch path. */
function mimeTypeFromExtension(videoUrl: string): string {
  const extension = path.extname(new URL(videoUrl).pathname).toLowerCase();
  switch (extension) {
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.mov':
      return 'video/quicktime';
    default:
      return 'video/mp4';
  }
}

/**
 * Fetches a direct video file URL into memory, aborting the moment the
 * response exceeds `MAX_UPLOAD_SIZE_MB` so an oversized remote file is
 * never fully buffered before rejection.
 */
async function fetchDirectVideo(videoUrl: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const maxBytes = config.MAX_UPLOAD_SIZE_MB * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(videoUrl, { signal: controller.signal });

    if (!response.ok || !response.body) {
      throw new UploadValidationError(
        `Could not fetch video from URL (HTTP ${response.status}).`,
        'URL_FETCH_FAILED'
      );
    }

    const contentType = response.headers.get('content-type');
    const mimeType = contentType?.startsWith('video/') ? contentType : mimeTypeFromExtension(videoUrl);

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        controller.abort();
        throw new UploadValidationError(
          `Remote file exceeds the maximum upload size of ${config.MAX_UPLOAD_SIZE_MB}MB.`,
          'FILE_TOO_LARGE'
        );
      }
      chunks.push(chunk);
    }

    return { buffer: Buffer.concat(chunks), mimeType };
  } catch (err) {
    if (err instanceof UploadValidationError) {
      throw err;
    }
    logger.warn({ err, videoUrl }, 'Direct video URL fetch failed');
    throw new UploadValidationError('Could not fetch video from the provided URL.', 'URL_FETCH_FAILED');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Normalizes either a direct video file URL or a hosted-link URL (YouTube,
 * Vimeo, etc, via yt-dlp) into the same `{ buffer, mimeType }` shape the
 * multipart file-upload path already produces — so every downstream step
 * (validateVideoFile, hashing, R2 write, Job creation, enqueue) in
 * `POST /api/v1/upload` runs completely unchanged regardless of which input
 * mode the caller used.
 */
export async function resolveVideoBuffer(videoUrl: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const isDirect = await isDirectVideoFile(videoUrl);

  if (isDirect) {
    logger.info({ videoUrl }, 'Resolved video URL as a direct file');
    return fetchDirectVideo(videoUrl);
  }

  logger.info({ videoUrl }, 'Resolved video URL as a hosted link; downloading via yt-dlp');
  const tmpDir = await mkdtemp(path.join(tmpdir(), 'reframe-ytdlp-'));

  try {
    const downloadedPath = await downloadVideoViaYtDlp(videoUrl, tmpDir);
    const buffer = await fs.readFile(downloadedPath);
    return { buffer, mimeType: 'video/mp4' };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch((err) => {
      logger.warn({ err, tmpDir }, 'Failed to clean up yt-dlp temp dir');
    });
  }
}
