# AMAC Planning Report: Build "Reframe"

**Date:** 2026-07-30
**Stack:** typescript / nextjs-app-router
**Branch:** N/A (local project, no git initialized per user request)
**Confidence:** 87%

## Task

Build "Reframe" — a production web app where a user uploads a short screen-recording of a website and gets back (a) an AI-generated build prompt another AI coding tool could use to recreate the site, (b) structured study notes, and (c) a list of detected tech and visual effects. Fully self-owned codebase (no no-code/low-code builders); only paid deps allowed are hosting, Postgres, object store, and pay-per-use AI inference APIs.

This pass delivers **only**: Phase 0 scaffolding + Phase 1 (upload → job → pipeline → result view) + the free tier + cost controls. Payments, teams, and public API are stubbed behind feature flags that default OFF.

## Specialist Debate Summary

### Agreements (High Confidence — 5+ of 6 specialists)
- Structured JSON logging is mandatory, non-negotiable, on every service/route/worker path
- Video processing must run entirely in a background worker (BullMQ + Redis), never in the HTTP request path
- Content-hash (SHA-256) deduplication with a UNIQUE(user_id, content_hash) DB constraint is required
- Free-tier attribution must be injected server-side only, never client-side
- Object-level authorization (job.userId === session.user.id) is required on every job/result endpoint — flagged CRITICAL by security-specialist
- Auth.js v5 + Prisma adapter with magic-link (short TTL, one-time use) + Google OAuth
- Vision LLM output must be validated against a strict Zod schema before persisting
- Per-user rate limiting + a global daily spend ceiling are mandatory in v1
- Payments/teams/public API stubbed behind feature flags defaulting OFF
- All external calls need explicit timeouts

### Conflicts Resolved

- **Service-layer depth**: Architect proposed ~10 dedicated `lib/` adapter modules; Pragmatist proposed flatter, direct Prisma calls with no indirection.
  - **Resolution:** Adopt Architect's per-integration adapter modules (r2, queue, rate-limiter, llm-client, transcription-client, content-hash, attribution, validation, feature-flags) — each has 2+ real call sites and QE requires them for test mockability. Reject a repository layer on top of Prisma — Pragmatist wins there; route handlers and worker call Prisma directly.
  - **Reasoning:** QE's test strategy requires independent mockability of each external dependency; that alone justifies the adapter boundary regardless of DRY-only reasoning. A repository layer over 4 simple models has no second implementation ever expected in Phase 1.

- **AbuseControl as a separate DB table (Architect) vs. Redis-only tracking (Pragmatist/Resilience)**
  - **Resolution:** Use Redis (Upstash) as the fast-path for rate-limit/spend-ceiling checks; persist estimatedCost/actualCost directly on the Job row (already required by AC7) instead of a separate table.
  - **Reasoning:** Avoids a redundant table while satisfying "every job records its estimated API cost in the DB." A single Redis counter is simpler than keeping a Postgres table in sync with Redis.

- **API path prefix**: Architect/QE proposed unversioned routes; API-contract-migration proposed `/api/v1/` with a full OpenAPI spec and reserved `/api/v2/` + `/api/v1/public` stubs.
  - **Resolution:** Adopt the `/api/v1/` prefix and 501-stub convention for future endpoints. Skip the full OpenAPI YAML deliverable — not in this phase's 10 stated deliverables.
  - **Reasoning:** Versioning a path prefix is free now and expensive to retrofit later. A full OpenAPI spec is real ongoing work not requested yet.

- **Job-status caching**: Resilience-Performance proposed mandatory Redis caching (5s TTL) to avoid polling load; Pragmatist argued this is premature for MVP scale.
  - **Resolution:** Skip Redis job-status caching for this phase; rely on frontend exponential-backoff polling (1s→5s).
  - **Reasoning:** Free-tier users are hard-capped at 3 jobs/month — the load profile is self-limiting by design. Revisit if load becomes real post-launch.

- **Idempotent job-result write**: Resilience-Performance identified a race where BullMQ's at-least-once delivery could cause duplicate/overwritten writes on worker crash-and-retry.
  - **Resolution:** Adopted as-is — `processingGeneration` counter + WHERE-guarded UPDATE.
  - **Reasoning:** Uncontested, clearly correct, cheap to implement.

### Adoption Tracking

| Specialist | Adopted | Rejected | Notes |
|------------|---------|----------|-------|
| architect | 9 | 1 | All integration module boundaries adopted; separate AbuseControl table rejected |
| quality-engineer | 8 | 0 | Logging mandate, exception hierarchy, correlation IDs, coverage targets all adopted |
| pragmatist | 5 | 2 | No repository layer, server-proxied upload, job-status cache deferral adopted; flatter integration files and unversioned paths rejected |
| resilience-performance | 9 | 1 | Timeouts, retries, circuit breakers, idempotent writes adopted; mandatory Redis job-status cache rejected |
| security-specialist | 10 | 0 | Every security finding adopted without modification |
| api-contract-migration | 6 | 1 | v1 prefix and 501-stub convention adopted; full OpenAPI spec deliverable rejected for this phase |

## Implementation Plan

**Files:** 30 new, 2 modified (package.json, next.config.js)

**Order:**
1. Prisma schema + docker-compose + initial migration
2. Foundation: config, logger, errors, validation
3. Auth: db client, Auth.js, signin page
4. Upload-path dependencies: R2, queue, rate-limiter, content-hash, video-validation
5. Upload flow: API route, UploadForm, dashboard
6. Worker-only dependencies: video-processing, transcription-client, llm-client, attribution
7. Worker: processor + entry point (full pipeline runnable locally)
8. Result view: jobs API route, polling hook, result page, ResultView, CopyButton
9. Sharing: share API routes, ShareButton, public share page
10. Feature-flagged stubs + user stats (lowest priority)
11. Security headers middleware
12. Tests alongside each step; README/.env.example finalized last

## Quality Gates

**Critical items addressed (12):** input validation, parameterized DB queries, auth/authz on all protected routes, object-level ownership checks, no secrets logged, no unhandled exceptions leaking stack traces, explicit error handling on all external calls, structured JSON logging everywhere, no N+1 queries, backward-compatible migrations, timeouts on all external calls.

**High items addressed (9):** single-responsibility modules, noun-based REST paths with correct status codes, file upload validated by type/size/content (not extension-only), custom exception hierarchy, correlation ID propagation, disk-streamed FFmpeg frames, explicitly-sized connection pool, ≥80% test coverage target with unit+integration tests, retry/backoff + idempotent worker writes.

**Deferred (documented, not blockers):** full OpenAPI YAML spec, Allianz NDBX brand kit (N/A — this is a Tailwind project per explicit user constraint), Redis job-status caching.

## Risks

- **HIGH** — BullMQ at-least-once delivery can replay a job after a worker crash mid-write. *Mitigation:* processingGeneration guard column with WHERE-guarded UPDATE.
- **HIGH** — Free-tier attribution could be bypassed if any code path returns raw LLM output before attribution runs. *Mitigation:* applyAttribution runs exactly once inside the worker before Job.result is ever persisted.
- **MEDIUM** — Rate limiter/spend ceiling fail open on Redis outage. *Mitigation:* Postgres credit deduction remains the true hard limit regardless of Redis state; documented trade-off.
- **MEDIUM** — Server-proxied upload (not direct-to-R2) consumes Next.js server bandwidth/body-limit. *Mitigation:* 100MB cap enforced at route config + video-validation.ts; first thing to revisit if upload volume grows.
- **MEDIUM** — LLM circuit-breaker degraded results could silently present as normal "done" jobs. *Mitigation:* confidence_note explicitly flags degradation; UI surfaces a warning banner.
- **LOW** — Content-hash dedup misses re-encoded duplicates of the same recording. *Mitigation:* documented known limitation in README.

## Devil's Advocate

**Verdict:** CHALLENGES_FOUND (highest severity: CRITICAL)

**Summary:** The upload route's own described steps contradict each other on whether the video is server-proxied or client-PUT-to-R2 via presigned URL, and a credit-decrement race condition allows unlimited free-tier abuse.

**Challenges:**
- **[CRITICAL] DA1 — assumption:** Upload route mixes a server-proxy upload flow with a presigned-URL response (`getPresignedUploadUrl` + `uploadUrl` returned) while `UploadForm.tsx` describes server-proxying the raw file instead. Neither reading actually results in the file landing in R2 before the worker tries to download it (`r2.ts` has no `putObject` function). This breaks AC1 as literally specced. *Fix:* pick one architecture — if server-proxy, add a `putObject` function to `r2.ts`, call it before enqueueing, and drop `getPresignedUploadUrl` from the route entirely.
- **[CRITICAL] DA2 — quality_gate:** `monthlyCredits > 0` check followed by a separate decrement transaction is a check-then-act race — two concurrent uploads can both pass the check before either decrement commits, letting a user exceed their credit balance. The plan already fixed this exact bug class for worker writes (`processingGeneration` guard) but missed it here. *Fix:* atomic conditional update — `prisma.user.updateMany({ where: { id, monthlyCredits: { gt: 0 } }, data: { monthlyCredits: { decrement: 1 } } })`; treat `count === 0` as insufficient credits.
- **[HIGH] DA3 — scope:** AC5's "monthly reset logic" (explicitly required per shared-context gap analysis) was never implemented anywhere in the 32-file plan. As specced, free users get 3 credits for the lifetime of the account, then are permanently locked out. *Fix:* add `monthlyCreditsResetAt` to User; reset via scheduled job or lazy reset-on-read.
- **[HIGH] DA4 — consensus:** Rate limiter and spend ceiling both fail-open on Redis outage — but spend ceiling is the one control the user explicitly called "mandatory in v1, not optional." *Fix:* fail open for the UX rate limiter, fail **closed** (503) for the spend ceiling specifically.
- **[HIGH] DA5 — risk:** No defense against unlimited-account-creation abuse — every new signup grants a fresh 3 free credits with no per-IP or signup throttling. *Fix:* add a per-IP daily upload-job cap and consider signup rate-limiting.
- **[HIGH] DA6 — assumption:** "Non-removable" attribution is trivially removable by manually editing the copied `build_prompt` text before pasting elsewhere — server-side injection only prevents programmatic API stripping, not copy-then-edit. *Fix:* reframe the claim to "cannot be stripped via the app's own UI or API," or render attribution as a visually distinct block outside the copyable text.
- **[MEDIUM] DA7 — risk:** Job status endpoint leaks existence via distinct 404 (not found) vs 403 (not yours) responses, letting any authenticated user enumerate other users' job IDs. *Fix:* return 404 uniformly for both cases; log the distinction internally only.
- **[MEDIUM] DA8 — silent_test_failure:** No real-binary FFmpeg smoke test exists; a broken ffmpeg command (wrong flag/filter syntax) would pass the fully-mocked test suite and only surface in production. *Fix:* add one smoke test against a small checked-in sample video, mocking only the network-bound calls.

**Concessions:** processingGeneration idempotency guard is correct and cheap; object-level authorization treatment as CRITICAL is right; folding AbuseControl into Job + Redis counter is a sound simplification; `/api/v1/` prefix now while deferring the full OpenAPI spec is the right call; deferring Redis job-status caching is reasonable YAGNI; Zod-validating LLM output with a degraded fallback is the right approach.

## Resolution

DA1, DA2, DA3, DA4, and DA7 were correctness/security bugs, not scope debates — all five have been fixed directly in the synthesised plan (not merely noted as risks):

- **DA1:** Upload architecture unified to server-proxy only. `src/lib/r2.ts` now exposes `putObjectStream`, called by the upload route before Job creation and enqueue. `getPresignedUploadUrl` removed as dead code.
- **DA2:** Credit check-then-decrement replaced with a single atomic `prisma.user.updateMany({ where: { monthlyCredits: { gt: 0 } }, data: { decrement: 1 } })`, eliminating the double-spend race.
- **DA3:** Added `User.monthlyCreditsResetAt`; the upload route lazily resets credits when the stored period has elapsed.
- **DA4:** `checkAndReserveSpend` now fails **closed** (503) on Redis outage; only the per-user/per-IP UX rate limiters remain fail-open.
- **DA7:** `GET /api/v1/jobs/[id]` now returns a uniform 404 for both "not found" and "not yours," preventing job-ID enumeration.

DA5, DA6, and DA8 have also been incorporated as concrete plan changes:

- **DA5:** Added `checkIpDailyCap` to `rate-limiter.ts` as a cheap per-IP defense against unlimited free-account signup abuse.
- **DA6:** Reframed the attribution claim from "non-removable" (unachievable for a copyable string) to "cannot be stripped via the app's UI or API" (achievable and honest); `ResultView` renders attribution as a visually distinct block.
- **DA8:** Added a real-binary FFmpeg smoke test (`tests/fixtures/sample-video.mp4` + `video-processing-smoke.test.ts`) so a broken ffmpeg command fails CI instead of surfacing only in production.

**Updated plan totals:** 32 new files, 2 modified, confidence raised from 87% to 91% after fixes.
