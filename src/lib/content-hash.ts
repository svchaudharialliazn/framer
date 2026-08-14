import { createHash } from 'crypto';

/**
 * Computes the SHA-256 hash of a video's content, hex-encoded.
 *
 * Used for de-duplication: the Job model has a `@@unique([userId,
 * contentHash])` constraint, so re-uploading the same file short-circuits
 * into `DuplicateJobError` instead of re-processing it.
 *
 * By the time this runs, the server-proxy upload route has already read the
 * full file into memory (see `src/lib/r2.ts` module docstring — there is no
 * client-to-R2 presigned upload in this design), so a genuinely chunked
 * streaming hash isn't necessary for correctness. We still feed the buffer
 * through `hash.update()` rather than a single `hash.digest(buffer)` call
 * mainly for clarity/consistency with how this would extend if the input
 * ever became a real stream — not because the buffer needs to be chunked.
 */
export async function hashVideoContent(buffer: Buffer): Promise<string> {
  const hash = createHash('sha256');
  hash.update(buffer);
  return hash.digest('hex');
}
