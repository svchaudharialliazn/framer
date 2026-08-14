/**
 * `src/lib/config.ts` parses `process.env` once at module load time, and
 * `src/lib/flags.ts` imports `config` from it — so to exercise different
 * values of FEATURE_PAYMENTS_ENABLED we must reset the module registry and
 * re-require both modules fresh, with the env var set immediately before
 * each fresh load. Plain jest module caching would otherwise mean every test
 * in this file observes whatever value was set at the very first import.
 */
describe('isFeatureEnabled("payments")', () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('resolves to false when FEATURE_PAYMENTS_ENABLED is unset (default)', async () => {
    let isFeatureEnabled: typeof import('@/lib/flags').isFeatureEnabled;

    jest.resetModules();
    delete process.env.FEATURE_PAYMENTS_ENABLED;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ({ isFeatureEnabled } = require('@/lib/flags'));

    await expect(isFeatureEnabled('payments')).resolves.toBe(false);
  });

  it('resolves to true when FEATURE_PAYMENTS_ENABLED="true" is set before a fresh module load', async () => {
    let isFeatureEnabled: typeof import('@/lib/flags').isFeatureEnabled;

    jest.resetModules();
    process.env.FEATURE_PAYMENTS_ENABLED = 'true';
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ({ isFeatureEnabled } = require('@/lib/flags'));

    await expect(isFeatureEnabled('payments')).resolves.toBe(true);
  });

  it(
    'resolves to false when FEATURE_PAYMENTS_ENABLED is the literal string "false" ' +
      '(guards against the z.coerce.boolean() footgun where Boolean("false") === true)',
    async () => {
      let isFeatureEnabled: typeof import('@/lib/flags').isFeatureEnabled;

      jest.resetModules();
      process.env.FEATURE_PAYMENTS_ENABLED = 'false';
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      ({ isFeatureEnabled } = require('@/lib/flags'));

      await expect(isFeatureEnabled('payments')).resolves.toBe(false);
    }
  );
});
