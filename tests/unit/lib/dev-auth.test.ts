/**
 * NOTE ON MOCK STRUCTURE: each `jest.mock(...)` factory below is
 * self-contained (only calls `jest.fn()`), following the same pattern as
 * tests/integration/upload-credit-atomicity.test.ts, to avoid Babel's
 * CommonJS-transform hoisting issues with `jest.mock()`.
 *
 * `getOrCreateDevUser`'s upsert result is memoized at module scope, so each
 * test below calls `jest.resetModules()` + re-`require`s `@/lib/dev-auth`
 * fresh to get an isolated cache rather than sharing one across tests.
 */
jest.mock('@/lib/auth', () => ({ auth: jest.fn() }));

jest.mock('@/lib/db', () => ({
  prisma: { user: { upsert: jest.fn() } },
}));

jest.mock('@/lib/config', () => ({
  config: { DEV_AUTH_BYPASS_ENABLED: false, FREE_TIER_MONTHLY_CREDITS: 3 },
}));

describe('dev-auth.ts', () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it('delegates to the real auth() when DEV_AUTH_BYPASS_ENABLED is false', async () => {
    const { auth: realAuth } = require('@/lib/auth');
    const { prisma } = require('@/lib/db');
    const { auth } = require('@/lib/dev-auth');

    const fakeSession = { user: { id: 'real-user-1' }, expires: '2099-01-01' };
    (realAuth as jest.Mock).mockResolvedValue(fakeSession);

    const result = await auth();

    expect(realAuth).toHaveBeenCalledTimes(1);
    expect(prisma.user.upsert).not.toHaveBeenCalled();
    expect(result).toBe(fakeSession);
  });

  it('returns a synthetic session without calling the real auth() when enabled', async () => {
    const { config } = require('@/lib/config');
    config.DEV_AUTH_BYPASS_ENABLED = true;

    const { auth: realAuth } = require('@/lib/auth');
    const { prisma } = require('@/lib/db');
    (prisma.user.upsert as jest.Mock).mockResolvedValue({ id: 'dev-user-1' });

    const { auth } = require('@/lib/dev-auth');
    const result = await auth();

    expect(realAuth).not.toHaveBeenCalled();
    expect(result.user.id).toBe('dev-user-1');
    expect(result.user.email).toBe('dev@local.test');
  });

  it('memoizes the dev user upsert across repeated calls within one process', async () => {
    const { config } = require('@/lib/config');
    config.DEV_AUTH_BYPASS_ENABLED = true;

    const { prisma } = require('@/lib/db');
    (prisma.user.upsert as jest.Mock).mockResolvedValue({ id: 'dev-user-1' });

    const { getOrCreateDevUser } = require('@/lib/dev-auth');

    await getOrCreateDevUser();
    await getOrCreateDevUser();
    await getOrCreateDevUser();

    expect(prisma.user.upsert).toHaveBeenCalledTimes(1);
  });
});
