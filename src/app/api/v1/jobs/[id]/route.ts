import { NextRequest, NextResponse } from 'next/server';

import { auth } from '@/lib/dev-auth';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { NotFoundError, toHttpResponse } from '@/lib/errors';

const logger = createLogger('jobs-route');

interface RouteParams {
  params: { id: string };
}

/**
 * Loads the job for `jobId` and enforces ownership, throwing the SAME
 * `NotFoundError` for both "job doesn't exist" and "job exists but belongs
 * to another user" (DA7). Do NOT split this into a distinct 403/Forbidden
 * path for the ownership-mismatch case — that would let any authenticated
 * caller enumerate which job ids correspond to real jobs belonging to other
 * users simply by observing 404 vs. 403. The two cases are only
 * distinguished internally, for observability (see the WARN log below),
 * never in the HTTP response shape or status code.
 */
async function loadOwnedJobOrThrow(jobId: string, requestingUserId: string) {
  const job = await prisma.job.findUnique({ where: { id: jobId } });

  if (!job) {
    // Normal, expected case (bad id, stale link, already-deleted job) — not
    // worth a WARN. Falls through to the same NotFoundError as the
    // ownership-mismatch branch below.
    throw new NotFoundError('Job not found');
  }

  if (job.userId !== requestingUserId) {
    // A genuine cross-user access attempt IS worth surfacing to
    // observability, but only internally — the response must stay
    // byte-for-byte identical to the not-found case.
    logger.warn(
      { requestingUserId, actualOwnerId: job.userId, jobId: job.id },
      'Rejected job access: caller is not the owner'
    );
    throw new NotFoundError('Job not found');
  }

  return job;
}

export async function GET(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } },
        { status: 401 }
      );
    }

    const job = await loadOwnedJobOrThrow(params.id, session.user.id);

    return NextResponse.json(
      {
        id: job.id,
        status: job.status,
        result: job.result,
        errorCode: job.errorCode,
        // Prisma `Decimal` instances don't serialize cleanly through
        // NextResponse.json (they'd otherwise come across as opaque
        // objects) — convert to plain numbers explicitly. `actualCostUsd`
        // is nullable until the job completes.
        estimatedCostUsd: job.estimatedCostUsd.toNumber(),
        actualCostUsd: job.actualCostUsd ? job.actualCostUsd.toNumber() : null,
        createdAt: job.createdAt,
        completedAt: job.completedAt,
      },
      { status: 200 }
    );
  } catch (err) {
    const { status, body } = toHttpResponse(err);
    return NextResponse.json(body, { status });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } },
        { status: 401 }
      );
    }

    const job = await loadOwnedJobOrThrow(params.id, session.user.id);

    // Hard delete is sufficient for this phase — no soft-delete/audit-trail
    // requirement has been specified for user-initiated cleanup.
    await prisma.job.delete({ where: { id: job.id } });

    return new NextResponse(null, { status: 204 });
  } catch (err) {
    const { status, body } = toHttpResponse(err);
    return NextResponse.json(body, { status });
  }
}
