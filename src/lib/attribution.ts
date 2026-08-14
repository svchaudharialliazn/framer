import type { VisionResult } from '@/lib/validation';

const FREE_TIER_ATTRIBUTION_SUFFIX = '\n\n---\nMade with Reframe (https://reframe.app)';

/**
 * Applies tier-based attribution to a `VisionResult`'s `build_prompt`.
 *
 * Server-side-only: this must never be called from client code, since the
 * whole point is that the attribution line is appended before the result
 * ever reaches the browser.
 *
 * IMPORTANT (per this project's Devil's Advocate review, DA6): the free-tier
 * attribution appended below is honestly described as "cannot be stripped
 * via Reframe's own UI or API" — NOT "non-removable". A user who copies the
 * `build_prompt` text can still manually delete the attribution line
 * afterward in their own editor; that's an inherent limitation of handing
 * over a copyable string, not a bug in this function. Do NOT attempt to
 * "fix" this later by trying to make the attribution un-strippable in some
 * technical way (e.g. obfuscation, watermark tricks) — that is not
 * achievable for plain-text output and isn't this function's job.
 */
export function applyAttribution(result: VisionResult, tier: 'free' | 'pro'): VisionResult {
  if (tier === 'pro') {
    // Payments (and therefore the pro tier) is behind an OFF feature flag in
    // this phase, so this branch is currently unreachable in production —
    // but it must still behave correctly for when that flag flips.
    return result;
  }

  return {
    ...result,
    build_prompt: `${result.build_prompt}${FREE_TIER_ATTRIBUTION_SUFFIX}`,
  };
}
