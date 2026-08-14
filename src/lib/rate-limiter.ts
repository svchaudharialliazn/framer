import { Redis } from '@upstash/redis';
import { Ratelimit } from '@upstash/ratelimit';
import { config } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { SpendCeilingError } from '@/lib/errors';

const logger = createLogger('rate-limiter');

// `Redis.fromEnv()` expects Upstash's own default env var names
// (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN), which happen to match
// ours here — but we construct explicitly rather than relying on that
// coincidence, so this keeps working even if `config.ts`'s schema ever
// renames these fields.
const redis = new Redis({
  url: config.UPSTASH_REDIS_REST_URL,
  token: config.UPSTASH_REDIS_REST_TOKEN,
});

const userRateLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(3, '1 h'),
  prefix: 'ratelimit:user',
});

const ipDailyCapLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.fixedWindow(10, '1 d'),
  prefix: 'ratelimit:ip',
});

const publicShareRateLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(30, '1 m'),
  prefix: 'ratelimit:share',
});

/**
 * Per-user upload rate limit: 3 requests per rolling hour.
 *
 * DA4: this is a UX throttle, not a cost control — the mandatory cost
 * control is `checkAndReserveSpend` below. So on any Upstash error/timeout
 * we FAIL OPEN: log a warning and let the request through rather than
 * blocking every upload whenever Upstash has a blip.
 */
export async function checkUserRateLimit(
  userId: string
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  try {
    // NOTE: `userRateLimiter` is already constructed with `prefix:
    // 'ratelimit:user'` — @upstash/ratelimit prepends that prefix to
    // whatever identifier is passed to `.limit()` itself, so passing just
    // the bare `userId` here (not a second `ratelimit:user:` prefix) avoids
    // a double-prefixed Redis key.
    const result = await userRateLimiter.limit(userId);

    if (result.success) {
      return { allowed: true };
    }

    const retryAfterSec = Math.max(0, Math.ceil((result.reset - Date.now()) / 1000));
    return { allowed: false, retryAfterSec };
  } catch (err) {
    logger.warn({ err, userId }, 'Upstash rate limit check failed; failing open for this user');
    return { allowed: true };
  }
}

/**
 * Per-IP daily upload cap (DA5): a cheap defense against unlimited
 * free-account-creation abuse. Per-user limits alone don't stop someone from
 * just signing up for fresh free credits on a new account, so this caps
 * total uploads per IP per day regardless of which account they land on.
 *
 * Same fail-open behavior as `checkUserRateLimit` — this is still a UX/abuse
 * throttle, not the mandatory spend ceiling.
 */
export async function checkIpDailyCap(
  ip: string,
  maxPerDay = 10
): Promise<{ allowed: boolean }> {
  try {
    // The limiter configured above is built with a fixed cap of 10/day. If a
    // caller asks for a different `maxPerDay`, build a one-off limiter for
    // that limit rather than silently ignoring the parameter.
    const limiter =
      maxPerDay === 10
        ? ipDailyCapLimiter
        : new Ratelimit({
            redis,
            limiter: Ratelimit.fixedWindow(maxPerDay, '1 d'),
            prefix: 'ratelimit:ip',
          });

    // Same double-prefix pitfall as `checkUserRateLimit` above: the limiter
    // already carries `prefix: 'ratelimit:ip'`, so pass the bare `ip` here.
    const result = await limiter.limit(ip);
    return { allowed: result.success };
  } catch (err) {
    logger.warn({ err, ip }, 'Upstash IP daily cap check failed; failing open for this IP');
    return { allowed: true };
  }
}

/**
 * Per-IP rate limit for the PUBLIC share-token retrieval route
 * (`GET /api/v1/share/[token]`): 30 requests per rolling minute per IP.
 *
 * This is deliberately a separate limiter/threshold from
 * `checkUserRateLimit`/`checkIpDailyCap` above, which are tuned for
 * authenticated upload abuse — a genuinely public, anonymous, unauthenticated
 * endpoint needs its own (generous but non-trivial) threshold, mainly to
 * blunt share-token enumeration attempts rather than to police legitimate
 * viewing/sharing traffic.
 *
 * Same fail-open behavior as the other two limiters above — this is a UX/
 * abuse throttle, not the mandatory spend ceiling, so an Upstash outage
 * should never block anonymous viewers from seeing a shared result.
 */
export async function checkPublicShareRateLimit(ip: string): Promise<{ allowed: boolean }> {
  try {
    // Same double-prefix pitfall as the other limiters above: `prefix:
    // 'ratelimit:share'` is already set on this Ratelimit instance.
    const result = await publicShareRateLimiter.limit(ip);
    return { allowed: result.success };
  } catch (err) {
    logger.warn(
      { err, ip },
      'Upstash public share rate limit check failed; failing open for this IP'
    );
    return { allowed: true };
  }
}

/**
 * Atomically checks-and-reserves against the global daily spend ceiling.
 *
 * DA4 — CRITICAL: unlike the two rate limiters above (which are just UX
 * throttles and fail open), this function FAILS CLOSED. The daily spend
 * ceiling is the one cost control the product owner explicitly called
 * "mandatory in v1, not optional" — it must never silently disable itself
 * just because Upstash is unreachable. So:
 *   - if the ceiling is exceeded (a normal, successful Redis response that
 *     tells us the total is over the limit), we throw `SpendCeilingError`.
 *   - if the Redis call itself throws (network error, timeout, etc.), we
 *     ALSO throw `SpendCeilingError` — an unverifiable ceiling is treated
 *     the same as an exceeded one, not as "no ceiling".
 *
 * We deliberately do NOT decrement/undo the increment when the ceiling is
 * exceeded: the increment already recorded the attempted spend, and leaving
 * it in place is fine (arguably correct) for ceiling-tracking purposes —
 * it reflects that this amount of spend was attempted against the day's
 * budget, not just what ultimately got approved.
 */
export async function checkAndReserveSpend(estimatedCostUsd: number): Promise<void> {
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD, UTC
  const key = `spend:${today}`;

  let newTotal: number;
  try {
    newTotal = await redis.incrbyfloat(key, estimatedCostUsd);
  } catch (err) {
    logger.error(
      { err, key, estimatedCostUsd },
      'Upstash spend-ceiling check failed (Redis unreachable); failing CLOSED per mandatory cost-control policy'
    );
    throw new SpendCeilingError(
      'Unable to verify daily spend ceiling; rejecting request to protect cost controls.'
    );
  }

  if (newTotal > config.DAILY_SPEND_LIMIT_USD) {
    logger.error(
      { key, newTotal, limit: config.DAILY_SPEND_LIMIT_USD, estimatedCostUsd },
      'Daily spend ceiling exceeded'
    );
    throw new SpendCeilingError('Daily spend ceiling reached. Please try again tomorrow.');
  }

  logger.info(
    { key, newTotal, limit: config.DAILY_SPEND_LIMIT_USD, estimatedCostUsd },
    'Reserved spend against daily ceiling'
  );
}
