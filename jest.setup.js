// NOTE: `@testing-library/jest-dom`'s matchers live in
// `jest.setup-after-env.js` (wired via `setupFilesAfterEnv`), not here.
// This file runs via `setupFiles`, which executes BEFORE the test framework
// (and therefore `expect`) is installed — requiring jest-dom here throws
// `ReferenceError: expect is not defined`. This file's only job is to seed
// `process.env` before any module-under-test can import `@/lib/config`.

// `src/lib/config.ts` parses `process.env` against a Zod schema at MODULE
// LOAD time and throws if any required (non-defaulted) field is missing.
// Every one of these must be set here, before any test file imports
// `@/lib/config` (directly or transitively), or the whole suite fails at
// import time. Keep this in sync with the schema in src/lib/config.ts.
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.UPSTASH_REDIS_REST_URL = 'https://fake-upstash.example.com';
process.env.UPSTASH_REDIS_REST_TOKEN = 'fake-token';
process.env.NEXTAUTH_SECRET = 'test-secret-at-least-32-characters-long';
process.env.NEXTAUTH_URL = 'http://localhost:3000';
process.env.GOOGLE_CLIENT_ID = 'fake-google-client-id';
process.env.GOOGLE_CLIENT_SECRET = 'fake-google-client-secret';
process.env.EMAIL_SERVER_HOST = 'localhost';
process.env.EMAIL_SERVER_PORT = '1025';
process.env.EMAIL_SERVER_USER = 'test';
process.env.EMAIL_SERVER_PASSWORD = 'test';
process.env.EMAIL_FROM = 'test@example.com';
process.env.R2_ACCOUNT_ID = 'fake-account-id';
process.env.R2_ACCESS_KEY_ID = 'fake-key-id';
process.env.R2_SECRET_ACCESS_KEY = 'fake-secret';
process.env.R2_BUCKET_NAME = 'test-bucket';
process.env.R2_ENDPOINT = 'https://fake.r2.cloudflarestorage.com';
process.env.ANTHROPIC_API_KEY = 'fake-anthropic-key';

// Explicitly pinned (rather than relying on the schema default) so the test
// suite's behavior never depends on whatever a developer's local .env
// happens to have DEV_AUTH_BYPASS_ENABLED set to — next/jest's config setup
// loads .env before spawning workers, so an unset value here would let a
// real .env override leak into test runs non-deterministically.
process.env.DEV_AUTH_BYPASS_ENABLED = 'false';
