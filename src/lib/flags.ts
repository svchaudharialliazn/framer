import { config } from './config';

export type FlagName = 'payments' | 'teams' | 'public_api';

/**
 * Feature flag resolver. In Phase 1 all three flags are hardcoded off via
 * environment variables, so this is a thin, synchronous-in-practice wrapper
 * around config.ts rather than a DB-backed flag service — building caching
 * or per-user overrides for three flags that are all off by design would be
 * over-engineering for this phase. The `FeatureFlag` Prisma model exists for
 * a later phase where flags need runtime/per-user control.
 */
export async function isFeatureEnabled(flagName: FlagName): Promise<boolean> {
  if (flagName === 'payments') return config.FEATURE_PAYMENTS_ENABLED;
  if (flagName === 'teams') return config.FEATURE_TEAMS_ENABLED;
  if (flagName === 'public_api') return config.FEATURE_PUBLIC_API_ENABLED;

  return false;
}
