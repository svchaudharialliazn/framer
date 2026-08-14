/**
 * `src/lib/config.ts` parses `process.env` against a Zod schema at MODULE
 * LOAD time. To test different env/NODE_ENV combinations we must reset the
 * module registry and re-require it fresh for each case, restoring
 * `process.env` from jest.setup.js's baseline afterward so later test files
 * aren't affected.
 */
const BASE_ENV = { ...process.env };

function loadConfigWith(overrides: Record<string, string>): () => unknown {
  jest.resetModules();
  process.env = { ...BASE_ENV, ...overrides };
  return () => require('@/lib/config');
}

afterEach(() => {
  process.env = { ...BASE_ENV };
  jest.resetModules();
});

describe('config.ts DEV_AUTH_BYPASS_ENABLED / NODE_ENV guard', () => {
  it('throws when DEV_AUTH_BYPASS_ENABLED=true and NODE_ENV=production', () => {
    const load = loadConfigWith({ DEV_AUTH_BYPASS_ENABLED: 'true', NODE_ENV: 'production' });

    expect(load).toThrow();
  });

  it('succeeds when DEV_AUTH_BYPASS_ENABLED=true and NODE_ENV=development', () => {
    const load = loadConfigWith({ DEV_AUTH_BYPASS_ENABLED: 'true', NODE_ENV: 'development' });

    expect(load).not.toThrow();
  });

  it('succeeds when DEV_AUTH_BYPASS_ENABLED=false and NODE_ENV=production', () => {
    const load = loadConfigWith({ DEV_AUTH_BYPASS_ENABLED: 'false', NODE_ENV: 'production' });

    expect(load).not.toThrow();
  });

  it('succeeds when DEV_AUTH_BYPASS_ENABLED is unset (defaults to false) and NODE_ENV=production', () => {
    const load = loadConfigWith({ NODE_ENV: 'production' });

    expect(load).not.toThrow();
  });
});
