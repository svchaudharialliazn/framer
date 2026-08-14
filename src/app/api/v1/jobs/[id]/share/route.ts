import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

import { auth } from '@/lib/dev-auth';
import { prisma } from '@/lib/db';
import { config } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { NotFoundError, toHttpResponse } from '@/lib/errors';

const logger = createLogger('jobs-share-route');

interface RouteParams {
  params: { id: string };
}

/** Builds the absolute, user-facing share URL from a raw token. */
function buildShareUrl(token: string): string {
  return `${config.NEXTAUTH_URL}/share/${token}`;
}

/**
 * Creates (or returns the existing) public share link for a job the caller
 * owns. Follows the same uniform-404 pattern as `jobs/[id]/route.ts` (DA7):
 * "doesn't exist" and "exists but belongs to someone else" are
 * indistinguishable in the response, only the ownership-mismatch case is
 * logged internally at WARN.
 */
export async function POST(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } },
        { status: 401 }
      );
    }

    const job = await prisma.job.findUnique({ where: { id: params.id } });

    if (!job) {
      throw new NotFoundError('Job not found');
    }

    if (job.userId !== session.user.id) {
      logger.warn(
        { requestingUserId: session.user.id, actualOwnerId: job.userId, jobId: job.id },
        'Rejected share-link creation: caller is not the owner'
      );
      throw new NotFoundError('Job not found');
    }

    if (job.status !== 'done') {
      return NextResponse.json(
        {
          error: {
            code: 'JOB_NOT_READY',
            message: 'This job has not finished processing yet.',
          },
        },
        { status: 400 }
      );
    }

    // A SharedResult may already exist for this job (SharedResult.jobId is
    // @unique) — return the existing token/URL rather than attempting a
    // second create, which would fail on the unique constraint anyway.
    const existing = await prisma.sharedResult.findUnique({ where: { jobId: job.id } });
    if (existing) {
      return NextResponse.json(
        { token: existing.token, shareUrl: buildShareUrl(existing.token) },
        { status: 201 }
      );
    }

    const token = crypto.randomBytes(24).toString('base64url');
    const sharedResult = await prisma.sharedResult.create({
      data: { jobId: job.id, token },
    });

    logger.info({ jobId: job.id, sharedResultId: sharedResult.id }, 'Created share link');

    return NextResponse.json(
      { token: sharedResult.token, shareUrl: buildShareUrl(sharedResult.token) },
      { status: 201 }
    );
  } catch (err) {
    const { status, body } = toHttpResponse(err);
    return NextResponse.json(body, { status });
  }
}
