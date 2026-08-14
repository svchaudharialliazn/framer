import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';

import { auth } from '@/lib/dev-auth';
import { prisma } from '@/lib/db';
import { config } from '@/lib/config';
import { createLogger, generateCorrelationId } from '@/lib/logger';
import { putObjectStream } from '@/lib/r2';
import { enqueueVideoJob } from '@/lib/queue';
import { checkUserRateLimit, checkIpDailyCap, checkAndReserveSpend } from '@/lib/rate-limiter';
import { hashVideoContent } from '@/lib/content-hash';
import { validateVideoFile } from '@/lib/video-validation';
import { resolveVideoBuffer } from '@/lib/video-source';
import { UploadUrlRequestSchema } from '@/lib/validation';
import {
  DuplicateJobError,
  InsufficientCreditsError,
  RateLimitError,
  toHttpResponse,
} from '@/lib/errors';

const logger = createLogger('upload-route');

// Next.js App Router route handlers don't expose the old Pages Router
// `api.bodyParser.sizeLimit` knob — there is no equivalent "request body size
// limit" segment config for Route Handlers (the closest analogue,
// `experimental.serverActions.bodySizeLimit` in next.config.js, only applies
// to Server Actions, not Route Handlers). `config.MAX_UPLOAD_SIZE_MB` is
// therefore enforced in application code inside `validateVideoFile` (see
// src/lib/video-validation.ts), which rejects oversized buffers AFTER
// they've already been read into memory. Any hosting-platform-level request
// body size limit (a reverse proxy, or a serverless platform's max payload
// size, e.g. Vercel's function payload limit) must independently be
// configured to allow at least `MAX_UPLOAD_SIZE_MB` through, or large-but-
// valid uploads will be rejected before this handler ever runs. This should
// be documented in the project README by a later layer.
//
// `maxDuration` (below) is a separate, legitimate route segment config for
// serverless function execution time, bumped up here since a full video
// buffer read + R2 write can exceed the platform default for a large file.
export const maxDuration = 120;

/**
 * Extracts the calling client's IP for the per-IP daily cap check.
 * `x-forwarded-for` may contain a comma-separated list (client, then any
 * proxies it passed through) — the first entry is the original client.
 */
function extractClientIp(request: NextRequest): string {
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const firstIp = forwardedFor.split(',')[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }

  const realIp = request.headers.get('x-real-ip');
  if (realIp) {
    return realIp;
  }

  // No IP-identifying header present (e.g. local dev). Fall back to a
  // constant bucket rather than throwing — the IP cap becomes a no-op
  // shared bucket in that environment, which is acceptable since it's not
  // the mandatory cost control (checkAndReserveSpend is).
  return 'unknown';
}

/** Best-effort file extension derived from mime type, for the R2 object key. */
function extensionForMimeType(mimeType: string): string {
  switch (mimeType) {
    case 'video/mp4':
      return 'mp4';
    case 'video/webm':
      return 'webm';
    case 'video/quicktime':
      return 'mov';
    default:
      return 'bin';
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const correlationId = request.headers.get('x-correlation-id') || generateCorrelationId();
  const log = logger.child({ correlationId });

  try {
    // (a) Authentication.
    const session = await auth();
    if (!session?.user?.id) {
      log.warn('Rejected upload: no authenticated session');
      return NextResponse.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } },
        { status: 401 }
      );
    }
    const userId = session.user.id;

    // (b)-(c) Per-IP daily cap, checked before we do any real work.
    const ip = extractClientIp(request);
    const ipCap = await checkIpDailyCap(ip);
    if (!ipCap.allowed) {
      log.warn({ userId, ip }, 'Rejected upload: IP daily cap exceeded');
      return NextResponse.json(
        { error: { code: 'RATE_LIMITED', message: 'Daily upload limit reached for this network.' } },
        { status: 429 }
      );
    }

    // (d) Two supported input modes, both normalized to the same
    // { buffer, mimeType } shape before validation:
    //  - multipart/form-data: the full file arrives in this request's body
    //    (server-proxy upload — there is deliberately no presigned-upload-
    //    URL step anywhere in this flow, see src/lib/r2.ts module docstring,
    //    DA1).
    //  - application/json with { videoUrl }: a direct video file URL or a
    //    hosted-link URL (YouTube, etc). `resolveVideoBuffer` (src/lib/
    //    video-source.ts) fetches/downloads it server-side and normalizes
    //    it into the same shape, so everything from validateVideoFile()
    //    onward is completely unaware of which mode was used.
    const contentType = request.headers.get('content-type') ?? '';
    let buffer: Buffer;
    let mimeType: string;

    if (contentType.includes('application/json')) {
      const rawBody = await request.json().catch(() => null);
      const parsedBody = UploadUrlRequestSchema.safeParse(rawBody);
      if (!parsedBody.success) {
        log.warn({ userId }, 'Rejected upload: invalid JSON body, expected { videoUrl }');
        return NextResponse.json(
          {
            error: {
              code: 'INVALID_FILE_TYPE',
              message: 'JSON upload requests must include a valid "videoUrl" field.',
            },
          },
          { status: 400 }
        );
      }

      ({ buffer, mimeType } = await resolveVideoBuffer(parsedBody.data.videoUrl));
    } else {
      const formData = await request.formData();
      const file = formData.get('video');
      if (!(file instanceof File)) {
        log.warn({ userId }, 'Rejected upload: missing "video" field in form data');
        return NextResponse.json(
          {
            error: {
              code: 'INVALID_FILE_TYPE',
              message: 'Request must include a "video" file field.',
            },
          },
          { status: 400 }
        );
      }

      buffer = Buffer.from(await file.arrayBuffer());
      mimeType = file.type;
    }

    log.info({ userId, sizeBytes: buffer.length, mimeType }, 'Received upload');

    // (e) Validation (size, mime type, duration). Throws UploadValidationError,
    // caught by the outer try/catch below.
    await validateVideoFile(buffer, mimeType);

    // (f) Content hash, used for per-user dedup.
    const contentHash = await hashVideoContent(buffer);

    // (g) Dedup check against existing Job for this user + content hash.
    const existingJob = await prisma.job.findUnique({
      where: { userId_contentHash: { userId, contentHash } },
    });
    if (existingJob) {
      log.info({ userId, jobId: existingJob.id }, 'Duplicate upload detected; short-circuiting');
      throw new DuplicateJobError('This video has already been uploaded.', existingJob.id);
    }

    // (h) Per-user rate limit.
    const rateLimit = await checkUserRateLimit(userId);
    if (!rateLimit.allowed) {
      log.warn({ userId, retryAfterSec: rateLimit.retryAfterSec }, 'Rejected upload: user rate limited');
      throw new RateLimitError('Too many uploads. Please try again later.', rateLimit.retryAfterSec);
    }

    // (i) Placeholder cost estimate. This will be superseded once
    // `estimateCostUsd` from src/lib/llm-client.ts exists in a later layer
    // (the real estimator needs per-frame sampling/token counts that this
    // route doesn't compute). For now a conservative flat estimate is
    // sufficient to feed the spend ceiling check and persist on the Job row.
    const estimatedCostUsd = 0.05;

    // (j) Mandatory global daily spend ceiling. Fails closed — lets
    // SpendCeilingError propagate to the outer catch.
    await checkAndReserveSpend(estimatedCostUsd);

    // (k) Lazy monthly credit reset + atomic conditional decrement (DA2/DA3).
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });

    const now = new Date();
    const resetAt = user.monthlyCreditsResetAt;
    const resetIsDue =
      resetAt.getUTCFullYear() < now.getUTCFullYear() ||
      (resetAt.getUTCFullYear() === now.getUTCFullYear() && resetAt.getUTCMonth() < now.getUTCMonth());

    const decrementUpdate = prisma.user.updateMany({
      where: { id: userId, monthlyCredits: { gt: 0 } },
      data: { monthlyCredits: { decrement: 1 } },
    });

    let decrementResult: { count: number };
    if (resetIsDue) {
      log.info({ userId, resetAt }, 'Monthly credit reset is due; resetting before decrement');
      const resetUpdate = prisma.user.update({
        where: { id: userId },
        data: {
          monthlyCredits: config.FREE_TIER_MONTHLY_CREDITS,
          monthlyCreditsResetAt: now,
        },
      });

      const [, decrementCountResult] = await prisma.$transaction([resetUpdate, decrementUpdate]);
      decrementResult = decrementCountResult;
    } else {
      decrementResult = await decrementUpdate;
    }

    if (decrementResult.count === 0) {
      log.warn({ userId }, 'Rejected upload: no monthly credits remaining');
      throw new InsufficientCreditsError('You have no credits remaining this month.');
    }

    // (l) Write to R2 FIRST — the Job row must not exist unless the video is
    // actually durably stored (DA1). If this throws (ProcessingError from
    // r2.ts), propagate to the outer catch without creating a Job or
    // enqueueing anything.
    const videoKey = `videos/${userId}/${contentHash}.${extensionForMimeType(mimeType)}`;
    await putObjectStream(videoKey, buffer, mimeType);

    // (m) Only now create the Job row.
    let job;
    try {
      job = await prisma.job.create({
        data: {
          userId,
          status: 'queued',
          videoKey,
          contentHash,
          estimatedCostUsd,
        },
      });
    } catch (err) {
      // Defensive second dedup guard: a race between step (g)'s read and
      // this create could have let two concurrent requests both pass the
      // findUnique check before either committed. The DB's unique
      // constraint is the real guard; on a P2002 violation, look up the
      // job that won the race and report it the same way DuplicateJobError
      // would.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winningJob = await prisma.job.findUnique({
          where: { userId_contentHash: { userId, contentHash } },
        });
        if (winningJob) {
          log.info(
            { userId, jobId: winningJob.id },
            'Lost dedup race on Job creation; returning existing job'
          );
          return NextResponse.json(
            {
              error: {
                code: 'DUPLICATE_JOB',
                message: 'This video has already been uploaded.',
                existingJobId: winningJob.id,
              },
            },
            { status: 409 }
          );
        }
      }
      throw err;
    }

    // (n) Enqueue for processing.
    await enqueueVideoJob(job.id);

    log.info({ userId, jobId: job.id }, 'Upload accepted and job enqueued');

    // (o)
    return NextResponse.json({ jobId: job.id }, { status: 201 });
  } catch (err) {
    if (err instanceof DuplicateJobError) {
      log.info({ existingJobId: err.existingJobId }, 'Returning duplicate job response');
    } else {
      log.error({ err }, 'Upload request failed');
    }

    const { status, body } = toHttpResponse(err);

    // DuplicateJobError carries existingJobId, which toHttpResponse's
    // generic AppError shape doesn't surface — attach it explicitly so the
    // client can redirect straight to the existing job.
    if (err instanceof DuplicateJobError) {
      return NextResponse.json(
        { error: { ...body.error, existingJobId: err.existingJobId } },
        { status }
      );
    }

    return NextResponse.json(body, { status });
  }
}
