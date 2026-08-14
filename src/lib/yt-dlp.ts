import { execFile, ChildProcess } from 'child_process';
import path from 'path';
import { readdir } from 'fs/promises';
import { createLogger } from '@/lib/logger';
import { UploadValidationError } from '@/lib/errors';
import { config } from '@/lib/config';

const logger = createLogger('yt-dlp');

const YTDLP_TIMEOUT_MS = 180_000; // 180s — hosted-link downloads can be slow; mirrors the generous-but-bounded ceiling ffmpeg/R2 use elsewhere.

/**
 * `YTDLP_PATH` env var takes precedence (useful if `yt-dlp` isn't on PATH,
 * or a specific pinned binary is preferred) and otherwise falls back to
 * relying on `yt-dlp` being resolvable via PATH. Unlike `FFMPEG_PATH`/
 * `FFPROBE_PATH`, there's no npm-distributed prebuilt binary to fall back
 * to here — yt-dlp must be installed as a system dependency (see README).
 * Deliberately read directly from `process.env` rather than through
 * `config.ts`'s Zod schema: this is an optional low-level binary-path
 * override, not required deployment config, matching how the ffmpeg/
 * ffprobe path overrides are handled.
 */
function resolveYtDlpPath(): string {
  return process.env.YTDLP_PATH || 'yt-dlp';
}

function runYtDlp(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const ytDlpBin = resolveYtDlpPath();
    logger.info({ args }, 'Starting yt-dlp download');

    let timedOut = false;
    let child: ChildProcess;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, YTDLP_TIMEOUT_MS);

    child = execFile(
      ytDlpBin,
      args,
      { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 1024 * 1024 * 32 },
      (err, stdout, stderr) => {
        clearTimeout(timer);

        if (err) {
          if (timedOut) {
            logger.error('yt-dlp download exceeded the timeout and was killed');
            reject(new UploadValidationError('Video download from URL timed out.', 'URL_FETCH_FAILED'));
            return;
          }

          logger.error({ err, stderr }, 'yt-dlp download failed');
          reject(
            new UploadValidationError(
              'Could not download video from the provided URL.',
              'URL_FETCH_FAILED'
            )
          );
          return;
        }

        resolve({ stdout, stderr });
      }
    );
  });
}

/**
 * Downloads a hosted video (YouTube, Vimeo, etc — anything yt-dlp
 * recognizes) into `destDir` and returns the path to the resulting file.
 *
 * Always forces mp4 output via `--merge-output-format mp4` so the caller
 * never has to guess the downloaded file's container/mime type — it's
 * always `video/mp4`, which then flows into the exact same
 * `validateVideoFile`/hash/R2/Job pipeline a direct file upload uses.
 *
 * `--max-filesize` is a defense-in-depth cap mirroring `MAX_UPLOAD_SIZE_MB`
 * — `validateVideoFile` re-checks the real downloaded size regardless, so
 * this just avoids downloading something enormous only to reject it after
 * the fact.
 */
export async function downloadVideoViaYtDlp(url: string, destDir: string): Promise<string> {
  const outputTemplate = path.join(destDir, 'source.%(ext)s');

  const args = [
    url,
    '-f',
    'bv*[height<=1080]+ba/b[height<=1080]',
    '--merge-output-format',
    'mp4',
    '--max-filesize',
    `${config.MAX_UPLOAD_SIZE_MB}M`,
    '--no-playlist',
    '-o',
    outputTemplate,
  ];

  await runYtDlp(args);

  const entries = await readdir(destDir);
  const downloaded = entries.find((name) => name.startsWith('source.'));

  if (!downloaded) {
    logger.error({ url, destDir }, 'yt-dlp reported success but produced no output file');
    throw new UploadValidationError(
      'Could not download video from the provided URL.',
      'URL_FETCH_FAILED'
    );
  }

  const downloadedPath = path.join(destDir, downloaded);
  logger.info({ url, downloadedPath }, 'yt-dlp download complete');
  return downloadedPath;
}
