/**
 * `src/lib/rate-limiter.ts` constructs a real `@upstash/redis` `Redis` client
 * and three `@upstash/ratelimit` `Ratelimit` instances at MODULE LOAD time,
 * using the fake Upstash URL/token from jest.setup.js. Calling the exported
 * functions without mocking would make real (failing) network calls. We
 * therefore mock both packages via `jest.doMock` (not the hoisted
 * `jest.mock`, so we can close over per-test mock functions) and require a
 * fresh copy of the module under test in each test.
 *
 * We also re-require `@/lib/errors` from the SAME fresh module registry
 * (after `jest.resetModules()`) rather than relying on the statically
 * imported `SpendCeilingError` at the top of this file — otherwise
 * `instanceof` checks would compare against a different class identity than
 * the one actually thrown by the freshly-loaded rate-limiter module.
 */
describe('rate-limiter', () => {
  let mockLimit: jest.Mock;
  let mockIncrbyfloat: jest.Mock;
  let rateLimiter: typeof import('@/lib/rate-limiter');
  let SpendCeilingError: typeof import('@/lib/errors').SpendCeilingError;

  beforeEach(() => {
    jest.resetModules();

    mockLimit = jest.fn();
    mockIncrbyfloat = jest.fn();

    jest.doMock('@upstash/redis', () => ({
      Redis: jest.fn().mockImplementation(() => ({
        incrbyfloat: mockIncrbyfloat,
      })),
    }));

    jest.doMock('@upstash/ratelimit', () => {
      class MockRatelimit {
        limit = mockLimit;
        static slidingWindow = jest.fn();
        static fixedWindow = jest.fn();
      }
      return { Ratelimit: MockRatelimit };
    });

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    rateLimiter = require('@/lib/rate-limiter');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ({ SpendCeilingError } = require('@/lib/errors'));
  });

  afterEach(() => {
    jest.dontMock('@upstash/redis');
    jest.dontMock('@upstash/ratelimit');
  });

  describe('checkUserRateLimit', () => {
    it('fails OPEN ({ allowed: true }) when the underlying Ratelimit.limit() rejects', async () => {
      mockLimit.mockRejectedValueOnce(new Error('Upstash unreachable'));

      const result = await rateLimiter.checkUserRateLimit('user-1');

      expect(result).toEqual({ allowed: true });
    });

    it('returns { allowed: false, retryAfterSec } when limit() resolves with success: false', async () => {
      const resetAt = Date.now() + 30_000;
      mockLimit.mockResolvedValueOnce({ success: false, reset: resetAt });

      const result = await rateLimiter.checkUserRateLimit('user-1');

      expect(result.allowed).toBe(false);
      expect(result.retryAfterSec).toBeGreaterThan(0);
      expect(result.retryAfterSec).toBeLessThanOrEqual(30);
    });
  });

  describe('checkAndReserveSpend', () => {
    it('throws SpendCeilingError when redis.incrbyfloat rejects (fail-closed, DA4)', async () => {
      mockIncrbyfloat.mockRejectedValueOnce(new Error('Redis unreachable'));

      await expect(rateLimiter.checkAndReserveSpend(0.05)).rejects.toThrow(SpendCeilingError);
    });

    it('throws SpendCeilingError when the returned total exceeds config.DAILY_SPEND_LIMIT_USD', async () => {
      // Default DAILY_SPEND_LIMIT_USD is 50 (no override set in jest.setup.js).
      mockIncrbyfloat.mockResolvedValueOnce(9999);

      await expect(rateLimiter.checkAndReserveSpend(0.05)).rejects.toThrow(SpendCeilingError);
    });

    it('resolves without throwing when the returned total is under the limit', async () => {
      mockIncrbyfloat.mockResolvedValueOnce(1.5);

      await expect(rateLimiter.checkAndReserveSpend(0.05)).resolves.toBeUndefined();
    });
  });
});
