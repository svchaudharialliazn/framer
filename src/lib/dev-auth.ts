import type { Session } from 'next-auth';
import { auth as realAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { config } from '@/lib/config';

export const DEV_USER_EMAIL = 'dev@local.test';

let memoizedDevUserId: string | undefined;

/**
 * Upserts the fixed dev user this module (and prisma/seed.ts) uses for the
 * auth bypass. Memoized in-process so repeated calls within one server
 * lifetime don't re-hit the DB.
 */
export async function getOrCreateDevUser(): Promise<{ id: string }> {
  if (memoizedDevUserId) {
    return { id: memoizedDevUserId };
  }

  const user = await prisma.user.upsert({
    where: { email: DEV_USER_EMAIL },
    update: {},
    create: {
      email: DEV_USER_EMAIL,
      name: 'Dev User',
      tier: 'free',
      monthlyCredits: config.FREE_TIER_MONTHLY_CREDITS,
    },
  });

  memoizedDevUserId = user.id;
  return user;
}

/**
 * Drop-in replacement for `@/lib/auth`'s `auth()`, same return shape.
 *
 * When `DEV_AUTH_BYPASS_ENABLED` is false (always true in production, per
 * the config.ts .refine() guard), this delegates straight to the real
 * Auth.js `auth()` — byte-identical behavior, including in tests that mock
 * `@/lib/auth` directly (e.g. upload-credit-atomicity.test.ts).
 *
 * When enabled, skips Auth.js entirely and returns a synthetic session for
 * an auto-provisioned dev user, so pages/routes that gate on
 * `session?.user?.id` work with no login page at all.
 */
export async function auth(): Promise<Session | null> {
  if (!config.DEV_AUTH_BYPASS_ENABLED) {
    return realAuth();
  }

  const user = await getOrCreateDevUser();

  return {
    user: { id: user.id, name: 'Dev User', email: DEV_USER_EMAIL },
    expires: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
  } as Session;
}
