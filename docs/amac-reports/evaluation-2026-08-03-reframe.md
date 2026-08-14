# AMAC Codebase Evaluation: reframe

**Date:** 2026-08-03
**Stack:** typescript / nextjs-14-app-router
**Overall Health Score:** 73/100

> **Context note:** This is a solo-founder / small-team consumer SaaS (screen-recording -> AI build prompt tool), not an Allianz insurance system. The GDPR gaps below are real for an EU-facing product handling emails and user-uploaded videos and should not be waved away — but they are startup-stage maturity gaps, not violations at a regulated insurance carrier, and are weighted accordingly. NDBX/Allianz-brand-kit frontend checks are N/A for this React/Next.js + Tailwind stack; frontend was judged on general React/WCAG merit instead.

## Domain Scores

| Domain | Score | Assessment |
|--------|-------|------------|
| Architecture | 8/10 | Well-documented tradeoffs (DA1-DA7), but thick route handlers with no service/repository layer recur across every endpoint |
| Quality | 8/10 | Excellent logging, type safety, zero lint warnings; 5 security-sensitive routes and all components have zero test coverage |
| Security | 7/10 | Strong auth/ownership/input-validation fundamentals; CRITICAL CVE in next-auth@5.0.0-beta.25's @auth/core dependency |
| GDPR | 6/10 | Good PII-safe logging foundation; no audit trail, no retention policy, right-to-erasure not implementable (R2 videos orphaned forever) |
| API Contract | 7/10 | Consistent error envelopes and correct status codes; no OpenAPI spec, undocumented v1->v2 versioning strategy |
| Resilience & Perf | 7/10 | Explicit timeouts and circuit breaker everywhere; several orphaned-record risks (queue enqueue, temp files, R2 videos) |
| Frontend | 8/10 | Clean React/Next.js server-client boundary and type safety; one real a11y gap (unlabeled, keyboard-inoperable upload control) |
| Pragmatism | 8/10 | Lean, no premature abstraction for unshipped features; minor DRY violations (triplicated timeout wrapper, dead premium-tier code) |

## Coding Checklist Scorecard

| # | Section | Status |
|---|---------|--------|
| 1 | Architecture & Design | PARTIAL |
| 2 | Security & Input Validation | **FAIL** (driven solely by the next-auth CVE — input validation/ownership/SQLi protection are all strong) |
| 3 | Error Handling | PARTIAL |
| 4 | Logging & Observability | PARTIAL |
| 5 | Performance & Scalability | PARTIAL |
| 6 | Testing | PARTIAL |
| 7 | Naming & Documentation | PASS |
| 8 | Database & Data Access | PASS |
| 9 | Frontend & Brand Kit | PARTIAL (NDBX N/A for this stack; judged on React/WCAG merit) |
| 10 | Resilience & Integrations | PARTIAL |
| 11 | Code Quality | PASS |
| 12 | GDPR & Data Compliance | **FAIL** (no audit trail, no retention/TTL, RTBF not implementable) |
| 13 | API Contract & Migration | PARTIAL |

**Result: 3/13 passing**

## CRITICAL Findings (2)

**[security] package.json:34**
Issue: next-auth@5.0.0-beta.25 pulls @auth/core <=0.41.2 with CRITICAL CVEs (getToken() uncaught exception, email-normalizer homoglyph bypass, OAuth PKCE/state/nonce cookies not bound to provider).
Recommendation: Upgrade to the patched 5.0.0-beta.32 and regression-test Google OAuth + magic-link flows. Note: still a beta, not GA — keep tracking for future CVEs.
Effort: SMALL

**[gdpr] prisma/schema.prisma; src/lib/r2.ts**
Issue: No audit trail for PII-bearing record changes, no retention/TTL policy, and right-to-erasure is not implementable — there is no `/user/delete` endpoint and `src/lib/r2.ts` has no delete-object function, so uploaded videos are orphaned in R2 forever after a Job row is deleted. This is also an unbounded infrastructure-cost gap (no entry in the spend ceiling).
Recommendation: Ship the urgent slice first — an R2 delete-object function invoked on Job deletion, plus a minimal `/api/v1/user/delete` endpoint. Defer the full audit-log/retention-sweep/export build to a follow-up.
Effort: SMALL (urgent slice) / LARGE (full capability)

## HIGH Findings (19)

- **[architecture]** Upload route embeds ~100 lines of auth/dedup/rate-limit/credit/storage orchestration directly in `POST`, with no service/repository layer — recurs across every route (`src/app/api/v1/upload/route.ts:139`)
- **[architecture]** AppError-to-output mapping duplicated between routes' `toHttpResponse()` and the worker's `resolveFailureDetails()` (`src/worker/processor.ts:64`)
- **[quality]** No tests on 5 security-sensitive routes (jobs/[id], share, stats) and zero React component tests despite Testing Library being installed
- **[frontend]** UploadForm's hidden file input and drop-zone lack labels; the drop-zone `<div>` also has no `tabIndex`/`role`/`onKeyDown`, so keyboard users cannot open the file picker at all (`src/components/UploadForm.tsx:92-112`)
- **[security]** npm audit HIGH: `glob` (dev-only) command injection; `next@14.2.15` within a DoS/cache-poisoning advisory range
- **[security]** Expired magic-link `VerificationToken` rows are never pruned (`src/lib/auth.ts:41`)
- **[security]** `user/stats` has no response DTO/Zod guard against accidental field leakage (`src/app/api/v1/user/stats/route.ts:24`)
- **[security]** 15-minute presigned R2 download URL can expire before the worker downloads on a long queue backlog (`src/lib/r2.ts:102`)
- **[resilience]** `PrismaClient` has no statement/pool timeout config (`src/lib/db.ts:14`)
- **[resilience]** `enqueueVideoJob` has no retry; a Redis blip orphans a queued Job that never processes (`src/lib/queue.ts:52`)
- **[resilience]** Worker temp dirs survive a crash with no startup sweep (`src/worker/processor.ts:115`)
- **[resilience]** Single-frame fallback reuses the 300s scene-detection ffmpeg timeout (`src/lib/video-processing.ts:43`)
- **[gdpr]** User email/name/image stored plaintext (app-layer encryption conflicts with the unique-login index — genuinely hard at this stage)
- **[gdpr]** userId/IP logged at INFO/WARN without redaction or documented retention (`src/lib/logger.ts:10`)
- **[gdpr]** No privacy policy or third-party processor disclosure (Groq/Upstash/R2)
- **[gdpr]** No mechanism to unlink OAuth providers or manage email preferences
- **[gdpr]** userId logged at INFO in the upload path (`src/app/api/v1/upload/route.ts:129`)
- **[api_contract]** No OpenAPI 3.x spec for any route
- **[api_contract]** v2/upload stub has no documented breaking-change/versioning strategy (`src/app/api/v2/upload/route.ts:1`)

## Cross-Cutting Themes

- Thin/absent test coverage on security-sensitive routes recurs across quality-engineer and pragmatist — confirmed by running `npm test` and listing `tests/`.
- The next-auth/@auth/core CVE is the single CRITICAL security item and the only hard merge-blocker in security; it's a dependency bump, not a flaw in the app's own auth logic.
- No data lifecycle management is the systemic GDPR root cause: audit trail, retention, and RTBF gaps all resolve through one erasure/retention/audit capability.
- "Orphaned records on partial failure" recurs: enqueue-without-retry, tmp-file leaks on crash, and R2 videos orphaned after Job deletion all point to missing cleanup/reconciliation paths.
- Documented DA1-DA7 tradeoffs (fail-open vs fail-closed, uniform-404, atomic credit decrement, no presigned uploads) are consistently praised by every specialist.
- Distributed-scale hardening gaps (process-local circuit breaker, no Prisma pool/timeout, no jitter, no health check) cluster in resilience and are appropriate to defer at single-instance startup scale.

## Strengths

- Idempotency guards: `processingGeneration` counter + guarded `updateMany` survive BullMQ at-least-once redelivery; content-hash dedup prevents re-processing.
- Deliberate fail-open (UX rate limits) vs fail-closed (mandatory spend ceiling) asymmetry.
- Atomic monthly-credit decrement with lazy reset, backed by a dedicated race-condition regression test.
- PII-safe auth logging (userId only, never email) and comprehensive Pino secret redaction; zero `console.log` in production code.
- Clean `AppError` hierarchy with client-safe responses (no stack traces leaked).
- Zero ESLint warnings, no dead/commented-out code, no `any` in production code, all 44 tests passing.
- Extensively documented DA1-DA7 architectural tradeoffs threaded through the code as inline rationale.
- Multi-layer input validation and Prisma parameterization (no SQL injection surface).
- Auth.js v5 database sessions (server-side revocable), short-lived magic-link tokens, uniform 404 to prevent job-id enumeration.
- Explicit timeouts on every external I/O, circuit breaker + backoff, graceful degradation instead of hard job failure.
- Config validated by Zod at boot with non-coercing boolean parsing; feature flags default OFF for a deliberately narrow v1 scope.
- Well-designed schema: unique dedup constraint, cascading deletes, correlation IDs threaded end-to-end.

## Top 10 Recommended Actions

1. **[SMALL]** Upgrade next-auth to 5.0.0-beta.32 and run npm audit fix; regression-test OAuth + magic-link — `SEC-CVE-NEXTAUTH`, `SEC-DEP-CVE-TRANSITIVE`
2. **[SMALL]** Ship the urgent GDPR data-lifecycle slice: R2 delete-object on Job deletion + minimal `/user/delete` endpoint — `GDPR-DATA-LIFECYCLE`
3. **[MEDIUM]** Add integration tests for security-sensitive routes (jobs ownership, share expiry/rate-limit, share idempotency, user stats) — `TEST-ROUTE-COMPONENT-COVERAGE`
4. **[LARGE]** Extract UploadService + JobRepository before payments/v2 logic ships — `ARCH-THICK-ROUTES`, `ARCH-ERR-MAPPING-DUP`
5. **[SMALL]** Dead-code / DRY cleanup: shared withTimeout, delete inert premium-tier plumbing, drop unused rate-limiter param — `PRAG-WITHTIMEOUT-DUP`, `PRAG-PREMIUM-DEAD-CODE`
6. **[SMALL]** GDPR logging hygiene: expand redaction, document retention window — `GDPR-LOG-REDACTION-PII`
7. **[SMALL]** Accessibility fixes: aria-labels + keyboard operability on the upload control — `FE-A11Y-UPLOAD-INPUT`
8. **[MEDIUM]** Resilience hardening: retry+jitter, health endpoint, worker startup error handling, temp-file sweep — `RESIL-RETRY-NO-JITTER`, `RESIL-QUEUE-ENQUEUE-RETRY`
9. **[LARGE]** Build the deferred remainder of GDPR data-lifecycle: export endpoint, retention sweep, audit log — `GDPR-DSAR-EXPORT`
10. **[MEDIUM]** Publish privacy policy, confirm third-party DPAs, add response DTOs — `GDPR-PRIVACY-POLICY-LEGAL-BASIS`

## Devil's Advocate

**Verdict:** CHALLENGES_FOUND (highest severity: HIGH)

1. **[HIGH, priority]** The CRITICAL GDPR data-lifecycle finding was originally ranked last (8th) in top priorities, behind cosmetic cleanup and aria-label fixes — corrected by splitting into an urgent SMALL slice (now rank 2) and a deferred LARGE slice (rank 10).
2. **[MEDIUM, score_accuracy]** Architecture's 8/10 may be generous: the thick-route pattern recurs across every route and shares a root cause with quality's test-coverage gaps.
3. **[MEDIUM, missing_problem]** UploadForm's drop-zone div has no `tabIndex`/`role`/`onKeyDown` — keyboard users cannot open the file picker at all, a stricter WCAG 2.1.1 failure than the labeling gap originally scored.
4. **[MEDIUM, systemic]** Orphaned R2 videos is filed only as a GDPR issue but is also an unbounded infrastructure-cost gap with no entry in the spend ceiling.
5. **[LOW, score_accuracy]** The next-auth fix lands on beta.32, still pre-GA, not a stable release.
6. **[MEDIUM, consensus]** All 8 specialists agree thick routes are fine to defer, but v2/upload (payments/teams) is already stubbed and will likely copy the same pattern.

**Concessions:** The verified false positive (frontend-specialist's signin-page label claim) was correctly caught and removed; the 1.5x GDPR/security weighting and NDBX-N/A judgment were correctly calibrated; the next-auth CVE, resilience orphaned-record findings, and fail-open/fail-closed rate-limiter asymmetry were all confirmed accurate.

All six challenges were incorporated directly into the findings, priorities, and recommended actions above.

## Evaluation Stats

- Specialists: 8 (architect, quality-engineer, pragmatist, frontend-specialist, resilience-performance, security-specialist, gdpr-compliance, api-contract-migration)
- Findings: 46 total (45 verified accurate, 1 false positive filtered by the Round 1.5 Sonnet verifier)
- Root-cause groups: 3 (GDPR data-lifecycle, orphaned-records-on-partial-failure, thick-routes/test-coverage)
