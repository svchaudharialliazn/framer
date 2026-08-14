const nextJest = require('next/jest');

const createJestConfig = nextJest({ dir: './' });

// next/jest defaults `testEnvironment` to 'jsdom', which is what we want
// here: it's a sensible single environment for both server-side lib tests
// (Node globals like Buffer/crypto are still available under jsdom) and the
// handful of React "use client" component tests that need
// @testing-library/react + jest-dom. We deliberately do NOT override this to
// 'node' — doing so would break DOM-based component tests, and nothing in
// the lib/service unit tests actually requires the 'node' environment
// specifically.
const customJestConfig = {
  moduleDirectories: ['node_modules', '<rootDir>/'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  setupFiles: ['<rootDir>/jest.setup.js'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup-after-env.js'],
  testPathIgnorePatterns: [
    '<rootDir>/tests/integration/video-processing-smoke.test.ts',
    '<rootDir>/.next/',
    '<rootDir>/node_modules/',
  ],
};

module.exports = createJestConfig(customJestConfig);
