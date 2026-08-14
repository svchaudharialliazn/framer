# Reframe

Reframe lets you upload a screen recording of a website and get back an AI-generated build prompt you can hand to another AI coding tool, structured study notes on what the site appears to be doing, and a probabilistic list of the tech stack and visual effects the recording seems to show. Nothing here is a certain claim about the site's actual implementation — it's inference from video frames alone, and the product is explicit about that (every detected item is labeled "PROBABLE", never definitive).

## Architecture

Reframe is split into three tiers, and the boundary between the first two is a hard architectural constraint, not just an organizational convenience.

```
 ┌──────────────────────────┐        ┌───────────────────────────┐
 │   Next.js App Router     │        │   Background worker       │
 │   (src/app/)              │        │   (src/worker/)            │
 │                           │        │                            │
 │  - pages (/, /dashboard,  │        │  npm run worker            │
 │    /jobs/[id], /share)    │        │  (tsx src/worker/index.ts) │
 │  - API routes             │        │                            │
 │    (src/app/api/**)       │        │  BullMQ Worker consuming   │
 │  - accepts uploads,       │        │  the 'analyze-video' queue │
 │    creates a queued Job   │        │  concurrency: 2            │
 │    row, enqueues it       │        │                            │
 │  - never runs ffmpeg or   │        │  runs the actual pipeline: │
 │    calls the LLM itself   │        │  download → extract frames │
 └─────────────┬─────────────┘        │  → LLM vision inference   │
               │ enqueue                │  → write result           │
               ▼                        │                            │
        ┌─────────────┐                └──────────────┬─────────────┘
        │  BullMQ      │◄────────────────────────────── │ consume
        │  queue       │                                │
        │ (Redis)      │────────────────────────────────┘
        └─────────────┘

 ┌───────────────────────────────────────────────────────────────────┐
 │  Data / infra layer                                               │
 │  - Postgres (via Prisma)      — Users, Jobs, SharedResults, flags │
 │  - Redis (BullMQ)             — the job queue above               │
 │  - Upstash Redis (REST)       — per-user/IP rate limiting +       │
 │                                  the global daily spend ceiling   │
 │  - Cloudflare R2              — object storage for uploaded video │
 └───────────────────────────────────────────────────────────────────┘
```

The Next.js process (`npm run dev` / `npm run start`) handles HTTP: it serves pages, accepts an uploaded video (server-proxy upload straight into R2, no client-to-R2 presigned URL), writes a `Job` row, and enqueues it onto BullMQ. It never runs ffmpeg or calls the LLM inline in a request handler.

The worker (`src/worker/`, started separately via `npm run worker`) is a standalone Node process with no HTTP server at all. It consumes the `analyze-video` BullMQ queue and runs the actual pipeline — downloading the video from R2, extracting keyframes with ffmpeg, running vision inference over those frames via the Anthropic Claude API, and writing the final result back to Postgres.

This separation exists because video processing, ffmpeg invocations, and LLM calls are all slow (the vision LLM call alone has a 180-second timeout; ffmpeg commands have a 300-second ceiling) and unpredictable in latency. Running any of that inside an HTTP request handler would tie up a request/response cycle for minutes and make the app impossible to scale or keep responsive. So the HTTP tier's job ends at "create a Job row and enqueue it" — everything expensive happens in the worker, asynchronously, and the frontend polls for job status instead.

Key modules in `src/lib/`:

- `config.ts` — parses and validates every environment variable at process startup via Zod; the app fails fast at boot if anything required is missing.
- `auth.ts` — Auth.js v5 configuration: database-backed sessions, Google OAuth, and a magic-link email ("nodemailer") provider.
- `db.ts` — the shared Prisma client singleton (survives Next.js dev-mode hot reload).
- `queue.ts` — the shared ioredis connection and the BullMQ `analyze-video` queue/producer.
- `r2.ts` — Cloudflare R2 client: server-proxy upload writes and short-lived presigned download URLs for the worker.
- `video-processing.ts` — runs ffmpeg to extract keyframes at a fixed sampling interval.
- `video-validation.ts` — pre-flight upload validation (size, mime type, duration via ffprobe) before any R2 write or DB row is created.
- `llm-client.ts` — calls the Anthropic Claude API's vision model for tech/effects inference, with retry, a circuit breaker, and schema-validation retry.
- `validation.ts` — Zod schemas for the LLM's structured output (`VisionResult`) and API request bodies.
- `attribution.ts` — appends the free-tier "Made with Reframe" attribution line to `build_prompt`.
- `content-hash.ts` — SHA-256 hashing of uploaded video bytes for dedup.
- `rate-limiter.ts` — Upstash-backed per-user/per-IP rate limiting and the global daily spend ceiling check.
- `errors.ts` — the app's typed error hierarchy and the single function that turns any error into a safe HTTP response body.
- `logger.ts` — Pino-based structured logging with credential redaction.
- `flags.ts` — resolves the three feature flags from `config.ts`.

## Local setup

1. Clone the repository and `cd` into the project directory.
2. `npm install`
3. `docker compose up -d` — starts local Postgres (port 5432) and Redis (port 6379) as defined in `docker-compose.yml`.
4. `cp .env.example .env` and fill in real values. `DATABASE_URL` and `REDIS_URL` can be left pointing at the docker-compose services as-is; `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `R2_*`, and `ANTHROPIC_API_KEY` are the ones that genuinely require signing up for an external service.
5. `npm run prisma:migrate` — creates the database schema from `prisma/schema.prisma`.
6. Run both of the following in separate terminals:
   - Terminal 1: `npm run dev` — starts the Next.js app.
   - Terminal 2: `npm run worker` — starts the background worker.

   Both must be running for an upload to actually get processed. The Next.js dev server alone will happily accept an upload, validate it, write it to R2, and create a queued `Job` row — but nothing will ever pick that job up and run the pipeline without the worker process also running. If you only run `npm run dev`, uploads will sit in the "queued" state forever.
7. Visit `http://localhost:3000`.

## Production build & deploy

1. Provision real Postgres, Redis, Upstash Redis, Cloudflare R2, and an SMTP provider — the docker-compose services in "Local setup" are dev-only and not meant to be run in production.
2. Set every variable from `.env.example` to production values in your deploy environment (not a checked-in `.env` file). Set `NODE_ENV=production` and leave `DEV_AUTH_BYPASS_ENABLED` unset or `false` — the app refuses to boot with the bypass on when `NODE_ENV=production`, so this is a hard guard, not just convention.
3. `npm ci` — installs exact dependency versions from `package-lock.json`.
4. `npm run prisma:migrate deploy` — applies committed migrations without generating new ones or prompting (unlike `prisma:migrate` alone, which runs `prisma migrate dev` and is dev-only).
5. `npm run build` — produces the Next.js production build.
6. Run both of the following as long-lived processes (e.g. under a process manager, or as two separate deployment targets/containers):
   - `npm run start` — serves the built Next.js app.
   - `npm run worker` — runs the background worker. As in local dev, no upload is ever processed without this running; it just accepts and queues without it.
7. Point your load balancer / reverse proxy at the `npm run start` process's port (Next.js defaults to `3000`, override with `PORT`).

## Dev mode (no login)

For quick local testing without going through Google OAuth or the magic-link email flow:

1. Install `yt-dlp` (needed to accept hosted-video-link input like YouTube URLs, not just direct file uploads/URLs): `brew install yt-dlp` (macOS) or `pip install -U yt-dlp` (cross-platform). Verify with `yt-dlp --version`.
2. In `.env`, set `DEV_AUTH_BYPASS_ENABLED=true`. The app refuses to boot with this set if `NODE_ENV=production`, so it's safe to leave in a local `.env` — it can never accidentally ship live. Google/SMTP credentials can stay as their `.env.example` placeholder values; they're never exercised while the bypass is on.
3. `npm run prisma:migrate && npm run prisma:seed` — the seed step upserts a fixed dev user; it's optional since `src/lib/dev-auth.ts` upserts the same user lazily on first request if you skip it.
4. Run both `npm run dev` and `npm run worker` as usual (two terminals).
5. Visit `http://localhost:3000/dashboard` directly — no sign-in redirect, no login page.

From there, use either "Upload file" (drag-and-drop or browse) or "Paste a video URL" (a direct `.mp4`/`.webm`/`.mov` link, or a hosted-video link like YouTube) in the upload form. Once a job completes, its result includes a "Detailed walkthrough" section — a chronological, timestamp-referencing description of what happens on screen throughout the recording, produced by densely sampling frames (`FRAME_SAMPLE_INTERVAL_SEC`, default 1fps) and batching them through Claude's vision model (`FRAME_BATCH_SIZE`, default 4 frames/call) before a final synthesis call combines all batch narratives into the structured result.

## Environment variables

See `.env.example` for the full list, grouped by which external service each one belongs to.

## Testing the upload → result flow locally

1. Sign in via magic link or Google OAuth. For local dev without a real SMTP provider configured, point `EMAIL_SERVER_*` at something like Mailtrap (or another SMTP-capturing dev tool) so you can grab the magic-link email from its web inbox rather than needing real email delivery.
2. Go to `/dashboard`.
3. Upload a short screen recording (under 120 seconds by default — see `FREE_TIER_MAX_VIDEO_SECONDS`).
4. Watch it process. The worker terminal will print a log line for each pipeline stage as it runs (downloading from R2, extracting keyframes, running vision inference).
5. Once processing finishes, you'll land on `/jobs/[id]` with the result: summary, detected stack, visual effects, study notes, and the generated build prompt.

## Cost controls

Reframe has several safeguards to keep inference costs bounded:

- **Per-user rate limiting** — each user is limited to a small number of uploads per rolling hour, and there's a separate per-IP daily cap to blunt abuse via freshly-created accounts. Both of these are UX/abuse throttles and fail open (i.e. an outage of the rate-limiting service doesn't block real uploads).
- **A global daily spend ceiling that fails closed** — unlike the rate limiters above, the daily spend ceiling is a mandatory control. If it can't be verified (for example, the rate-limiting Redis is unreachable), new uploads are rejected rather than silently allowed through — an unverifiable ceiling is treated the same as an exceeded one.
- **Content-hash deduplication** — re-uploading the exact same video file never gets reprocessed or re-billed; the app recognizes the identical upload and short-circuits back to the existing result.
- **Cheap-model-by-default** — inference uses the cheaper LLM model by default. A "premium" tier exists as a code path but is inert; it's reserved for a paid tier that hasn't been built yet.

## Feature flags

Three feature flags exist, and all three default to `false`:

- `FEATURE_PAYMENTS_ENABLED`
- `FEATURE_TEAMS_ENABLED`
- `FEATURE_PUBLIC_API_ENABLED`

While off, their corresponding routes (`/api/v2/upload`, `/api/v1/public`) return `501 Not Implemented`. This is intentional, not a bug — payments, teams, and the public API are all out of scope for this build phase.

## Running tests

- `npm test` — runs the full test suite.
- `npm run test:coverage` — runs the suite with a coverage report.

## Known limitations (this phase)

- Content-hash dedup only catches byte-identical re-uploads. A re-encoded or re-exported copy of the same recording will have a different hash and will be treated as a brand-new job.
- The free-tier attribution line appended to `build_prompt` cannot be stripped via Reframe's own UI or API, but it's a plain-text suffix — once a user copies the text, nothing stops them from manually deleting it in their own editor afterward. It can only be guaranteed present through the app's own UI/API, not against manual editing of copied plain text.
- Job status is polled by the client rather than pushed via WebSocket. This is fine at this project's expected free-tier scale, but it's the first thing to revisit if load grows.
- Payments, teams, and the public API are stubbed (their routes exist and return `501`) but not implemented.
