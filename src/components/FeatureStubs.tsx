import { isFeatureEnabled } from '@/lib/flags';

/**
 * Visible-but-disabled placeholders reserving UI space for the Payments and
 * Teams features while they're gated off (see src/lib/flags.ts). Each card
 * is skipped entirely once its flag flips on — the real feature UI, when it
 * exists, lives elsewhere and this component has no role in rendering it.
 */
export async function FeatureStubs() {
  const [paymentsEnabled, teamsEnabled] = await Promise.all([
    isFeatureEnabled('payments'),
    isFeatureEnabled('teams'),
  ]);

  if (paymentsEnabled && teamsEnabled) {
    return null;
  }

  return (
    <section className="flex flex-col gap-2 sm:flex-row">
      {!paymentsEnabled && (
        <div className="flex flex-1 flex-col gap-2 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
          <p className="text-sm font-medium text-gray-500">Upgrade to Pro — Coming soon</p>
          <button
            type="button"
            disabled
            className="cursor-not-allowed rounded-md bg-gray-200 px-3 py-1.5 text-sm font-medium text-gray-400"
          >
            Upgrade
          </button>
        </div>
      )}

      {!teamsEnabled && (
        <div className="flex flex-1 flex-col gap-2 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
          <p className="text-sm font-medium text-gray-500">Team workspaces — Coming soon</p>
          <button
            type="button"
            disabled
            className="cursor-not-allowed rounded-md bg-gray-200 px-3 py-1.5 text-sm font-medium text-gray-400"
          >
            Create a team
          </button>
        </div>
      )}
    </section>
  );
}
