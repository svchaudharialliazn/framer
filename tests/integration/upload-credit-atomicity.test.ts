import type { NextRequest } from 'next/server';

/**
 * Regression test for DA2: the credit-decrement race condition fix in
 * `src/app/api/v1/upload/route.ts`. The fix replaced a separate
 * check-then-decrement pattern with a single atomic
 * `prisma.user.updateMany({ where: { id, monthlyCredits: { gt: 0 } }, data:
 * { monthlyCredits: { decrement: 1 } } })` call, so that two concurrent
 * requests can never both observe "credits > 0" and both decrement past
 * zero.
 *
 * This deliberately does not stand up a real HTTP server. It imports the
 * route's POST handler directly and mocks every dependency it touches
 * (auth, db, r2, queue, rate-limiter, content-hash, video-validation) so
 * that only the credit-decrement call under test executes meaningfully.
 * `@prisma/client` is also mocked, both because it isn't actually installed
 * in this environment and because the route only needs the
 * `Prisma.PrismaClientKnownRequestError` class from it for a P2002 check
 * that these tests don't exercise.
 */

// NOTE ON MOCK STRUCTURE: each `jest.mock(...)` factory below is
// self-contained (it only calls `jest.fn()`, never references an
// externally-declared `const`). This is deliberate, not stylistic: Babel's
// CommonJS transform hoists `import` statements above ordinary `const`
// declarations in the same module, and `jest.mock()` calls are hoisted
// above everything else again on top of that. If a factory closed over a
// `const mockFoo = jest.fn()` declared later in this file, the hoisted
// `import { POST } from '@/app/api/v1/upload/route'` below would trigger
// the mock factory before `mockFoo` had been initialized, throwing
// `ReferenceError: Cannot access 'mockFoo' before initialization`. Instead,
// we import the (now-mocked) modules AFTER all `jest.mock()` calls and cast
// their exports to `jest.Mock` to get a handle for `.mockResolvedValue(...)`
// etc. in the tests below.
jest.mock('@/lib/auth', () => ({ auth: jest.fn() }));

jest.mock('@/lib/db', () => ({
  prisma: {
    job: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    user: {
      findUniqueOrThrow: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock('@prisma/client', () => ({
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code?: string;
    },
  },
}));

jest.mock('@/lib/r2', () => ({ putObjectStream: jest.fn() }));

jest.mock('@/lib/queue', () => ({ enqueueVideoJob: jest.fn() }));

jest.mock('@/lib/rate-limiter', () => ({
  checkUserRateLimit: jest.fn(),
  checkIpDailyCap: jest.fn(),
  checkAndReserveSpend: jest.fn(),
}));

jest.mock('@/lib/content-hash', () => ({ hashVideoContent: jest.fn() }));

jest.mock('@/lib/video-validation', () => ({ validateVideoFile: jest.fn() }));

import { POST } from '@/app/api/v1/upload/route';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { putObjectStream } from '@/lib/r2';
import { enqueueVideoJob } from '@/lib/queue';
import { checkUserRateLimit, checkIpDailyCap, checkAndReserveSpend } from '@/lib/rate-limiter';
import { hashVideoContent } from '@/lib/content-hash';
import { validateVideoFile } from '@/lib/video-validation';

const mockAuth = auth as jest.Mock;
const mockFindUnique = prisma.job.findUnique as jest.Mock;
const mockJobCreate = prisma.job.create as jest.Mock;
const mockFindUniqueOrThrow = prisma.user.findUniqueOrThrow as jest.Mock;
const mockUpdateMany = prisma.user.updateMany as jest.Mock;
const mockPutObjectStream = putObjectStream as jest.Mock;
const mockEnqueueVideoJob = enqueueVideoJob as jest.Mock;
const mockCheckUserRateLimit = checkUserRateLimit as jest.Mock;
const mockCheckIpDailyCap = checkIpDailyCap as jest.Mock;
const mockCheckAndReserveSpend = checkAndReserveSpend as jest.Mock;
const mockHashVideoContent = hashVideoContent as jest.Mock;
const mockValidateVideoFile = validateVideoFile as jest.Mock;

const USER_ID = 'user-1';

function makeRequest(): NextRequest {
  const file = new File(['fake video bytes'], 'video.mp4', { type: 'video/mp4' });
  const formData = {
    get: (key: string) => (key === 'video' ? file : null),
  };

  return {
    headers: { get: () => null },
    formData: async () => formData,
  } as unknown as NextRequest;
}

describe('upload route: atomic credit decrement (DA2 regression guard)', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockAuth.mockResolvedValue({ user: { id: USER_ID } });
    mockCheckIpDailyCap.mockResolvedValue({ allowed: true });
    mockCheckUserRateLimit.mockResolvedValue({ allowed: true });
    mockCheckAndReserveSpend.mockResolvedValue(undefined);
    mockHashVideoContent.mockResolvedValue('a'.repeat(64));
    mockValidateVideoFile.mockResolvedValue({ durationSec: 10 });
    mockFindUnique.mockResolvedValue(null); // no existing duplicate job

    // monthlyCreditsResetAt is "now", so resetIsDue is false and the route
    // takes the simple (non-$transaction) updateMany path.
    mockFindUniqueOrThrow.mockResolvedValue({
      id: USER_ID,
      monthlyCreditsResetAt: new Date(),
    });

    mockPutObjectStream.mockResolvedValue(undefined);
    mockEnqueueVideoJob.mockResolvedValue(undefined);
    mockJobCreate.mockResolvedValue({ id: 'job-1' });
  });

  it('decrements credits via an atomic updateMany whose where-clause requires monthlyCredits: { gt: 0 }', async () => {
    mockUpdateMany.mockResolvedValue({ count: 1 });

    const response = await POST(makeRequest());

    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: USER_ID,
          monthlyCredits: { gt: 0 },
        }),
        data: expect.objectContaining({
          monthlyCredits: { decrement: 1 },
        }),
      })
    );

    expect(response.status).toBe(201);
  });

  it('returns 402 InsufficientCreditsError when updateMany reports count: 0 (credits already exhausted)', async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 });

    const response = await POST(makeRequest());
    const body = await response.json();

    expect(response.status).toBe(402);
    expect(body.error.code).toBe('INSUFFICIENT_CREDITS');

    // The job must never be created/enqueued once credits are exhausted.
    expect(mockJobCreate).not.toHaveBeenCalled();
    expect(mockEnqueueVideoJob).not.toHaveBeenCalled();
  });
});
