import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { ProcessingError } from '@/lib/errors';

/**
 * Cloudflare R2 (S3-compatible) client.
 *
 * IMPORTANT (DA1): the upload path in this project is server-proxy only.
 * The Next.js API route receives the full video file server-side and writes
 * it into R2 itself via `putObjectStream` below. There is deliberately NO
 * presigned browser-to-R2 upload URL anywhere in this module — do not add
 * one. The only presigned URL this module produces is a short-lived
 * *download* URL, used by the worker to pull the video back out of R2 for
 * processing.
 */
const s3Client = new S3Client({
  region: 'auto',
  endpoint: config.R2_ENDPOINT,
  // Path-style addressing (bucket in the URL path, not a subdomain) works
  // against both Cloudflare R2 and S3-compatible local stand-ins (e.g.
  // MinIO for local dev) without any extra DNS/virtual-host setup.
  forcePathStyle: true,
  credentials: {
    accessKeyId: config.R2_ACCESS_KEY_ID,
    secretAccessKey: config.R2_SECRET_ACCESS_KEY,
  },
});

const logger = createLogger('r2');

// The resilience/performance review asked for an explicit timeout around
// 60-90s on R2 reads/writes rather than relying on whatever the AWS SDK's
// default socket/request timeout happens to be. Configuring a fully custom
// NodeHttpHandler here would add meaningful complexity (separate agent,
// keep-alive tuning, etc.) for marginal benefit, so instead we wrap each
// call in a Promise.race against an explicit timeout — simple, easy to
// reason about, and gives us the 90s ceiling the review wanted.
const R2_OPERATION_TIMEOUT_MS = 90_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`R2 operation "${operation}" timed out after ${timeoutMs}ms`));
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

/**
 * Writes a video buffer into R2 at `key`. This is called directly from the
 * upload API route with the full file body already in memory (server-proxy
 * upload — see module docstring above), never from a client-supplied
 * presigned URL.
 *
 * Never lets the raw AWS SDK error escape to the caller: on any failure this
 * throws a `ProcessingError` with a client-safe message, after logging the
 * real error internally.
 */
export async function putObjectStream(
  key: string,
  body: Buffer | Uint8Array,
  mimeType: string
): Promise<void> {
  try {
    await withTimeout(
      s3Client.send(
        new PutObjectCommand({
          Bucket: config.R2_BUCKET_NAME,
          Key: key,
          Body: body,
          ContentType: mimeType,
        })
      ),
      R2_OPERATION_TIMEOUT_MS,
      'putObjectStream'
    );

    logger.info({ key, mimeType, bytes: body.length }, 'Uploaded object to R2');
  } catch (err) {
    logger.error({ err, key, mimeType }, 'Failed to write object to R2');
    throw new ProcessingError('Failed to store uploaded video. Please try again.');
  }
}

/**
 * Produces a short-lived presigned GET URL for `key`, used by the worker to
 * fetch the video back out of R2 for processing. Defaults to a 15-minute
 * expiry, which should comfortably cover the time between job pickup and
 * the worker starting its download.
 */
export async function getPresignedDownloadUrl(key: string, expiresInSec = 900): Promise<string> {
  try {
    const url = await withTimeout(
      getSignedUrl(
        s3Client,
        new GetObjectCommand({
          Bucket: config.R2_BUCKET_NAME,
          Key: key,
        }),
        { expiresIn: expiresInSec }
      ),
      R2_OPERATION_TIMEOUT_MS,
      'getPresignedDownloadUrl'
    );

    return url;
  } catch (err) {
    logger.error({ err, key }, 'Failed to generate presigned download URL for R2 object');
    throw new ProcessingError('Failed to generate video download URL.');
  }
}
