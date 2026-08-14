import { NextResponse } from 'next/server';

import { auth } from '@/lib/dev-auth';
import { prisma } from '@/lib/db';
import { config } from '@/lib/config';
import { toHttpResponse } from '@/lib/errors';
import { createLogger } from '@/lib/logger';

const logger = createLogger('user-stats-route');

export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } },
        { status: 401 }
      );
    }
    const userId = session.user.id;

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { monthlyCredits: true, monthlyCreditsResetAt: true },
    });

    const now = new Date();
    const startOfCurrentMonthUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
    );

    const [jobsThisMonth, jobsForCostSum] = await Promise.all([
      prisma.job.count({
        where: { userId, createdAt: { gte: startOfCurrentMonthUtc } },
      }),
      prisma.job.findMany({
        where: { userId, createdAt: { gte: startOfCurrentMonthUtc } },
        select: { estimatedCostUsd: true, actualCostUsd: true },
      }),
    ]);

    const totalCostThisMonthUsd = jobsForCostSum.reduce(
      (sum, job) => sum + (job.actualCostUsd?.toNumber() ?? job.estimatedCostUsd.toNumber()),
      0
    );

    return NextResponse.json(
      {
        monthlyCredits: user.monthlyCredits,
        monthlyCreditsLimit: config.FREE_TIER_MONTHLY_CREDITS,
        jobsThisMonth,
        totalCostThisMonthUsd,
      },
      { status: 200 }
    );
  } catch (err) {
    logger.error({ err }, 'Failed to load user stats');
    const { status, body } = toHttpResponse(err);
    return NextResponse.json(body, { status });
  }
}
