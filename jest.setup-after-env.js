// Runs via `setupFilesAfterEnv`, after the Jest test framework (`expect`,
// `describe`, etc.) is installed — this is where `@testing-library/jest-dom`
// matchers must be registered. See `jest.setup.js` for the env-var seeding
// that has to happen earlier, via `setupFiles`.
require('@testing-library/jest-dom');
