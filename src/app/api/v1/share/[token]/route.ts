import { NextRequest, NextResponse } from 'next/server';

import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { checkPublicShareRateLimit } from '@/lib/rate-limiter';
import { NotFoundError, toHttpResponse } from '@/lib/errors';

const logger = createLogger('share-route');

interface RouteParams {
  params: { token: string };
}

/**
 * Extracts the calling client's IP for the public share rate limit. Same
 * `x-forwarded-for`-first approach as the upload route
 * (`src/app/api/v1/upload/route.ts`).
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

  return 'unknown';
}

/**
 * PUBLIC, unauthenticated retrieval of a shared result. Anyone with the
 * token can view it — that's the whole point of the feature — so this
 * route deliberately does NOT call `auth()`.
 *
 * Note: `job.result` is NOT re-attributed here. Attribution (the "Made with
 * Reframe" footer appended to `build_prompt` for free-tier jobs) is applied
 * exactly once, server-side in the worker, before the Job's `result` is ever
 * persisted. Re-applying it here would double-append the attribution line.
 */
export async function GET(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const ip = extractClientIp(request);
    const rateLimit = await checkPublicShareRateLimit(ip);
    if (!rateLimit.allowed) {
      logger.warn({ ip }, 'Rejected share lookup: public rate limit exceeded');
      return NextResponse.json(
        { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' } },
        { status: 429 }
      );
    }

    const sharedResult = await prisma.sharedResult.findUnique({
      where: { token: params.token },
      include: { job: true },
    });

    if (!sharedResult || (sharedResult.expiresAt && sharedResult.expiresAt < new Date())) {
      throw new NotFoundError('Shared result not found');
    }

    const response = NextResponse.json(
      {
        result: sharedResult.job.result,
        jobStatus: sharedResult.job.status,
        createdAt: sharedResult.createdAt,
      },
      { status: 200 }
    );

    // A shared, publicly-viewable result can tolerate some staleness — this
    // is SEO/CDN friendly and reduces load from repeated views of the same
    // link.
    response.headers.set('Cache-Control', 'public, max-age=300, s-maxage=3600');

    return response;
  } catch (err) {
    const { status, body } = toHttpResponse(err);
    return NextResponse.json(body, { status });
  }
}
