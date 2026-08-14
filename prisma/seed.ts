import { getOrCreateDevUser } from '@/lib/dev-auth';

/**
 * Convenience seed for local dev: upserts the same fixed dev user
 * `src/lib/dev-auth.ts` lazily creates on first request when
 * DEV_AUTH_BYPASS_ENABLED=true. Running this ahead of time is optional —
 * skipping it just means the first request pays the upsert cost instead.
 */
async function main(): Promise<void> {
  const user = await getOrCreateDevUser();
  // eslint-disable-next-line no-console
  console.log('Seeded dev user:', user.id);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Seed failed:', err);
  process.exit(1);
});
