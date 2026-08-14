import pino from 'pino';
import pretty from 'pino-pretty';
import { randomUUID } from 'crypto';

// Redact anything that looks like a credential regardless of where it shows
// up in a logged object graph. Pino's wildcard paths only match one level of
// nesting per `*`, so we list the common nesting depths we actually log at
// (top-level, one level deep via `*`, and the well-known Authorization
// header location) rather than trying to build a single catch-all pattern.
const REDACT_PATHS = [
  'token',
  'secret',
  'key',
  'password',
  'apiKey',
  '*.token',
  '*.secret',
  '*.key',
  '*.password',
  '*.apiKey',
  '*.*.token',
  '*.*.secret',
  '*.*.key',
  '*.*.password',
  '*.*.apiKey',
  'req.headers.authorization',
  '*.req.headers.authorization',
];

const isProduction = process.env.NODE_ENV === 'production';

const basePinoOptions: pino.LoggerOptions = {
  level: process.env.LOG_LEVEL ?? (isProduction ? 'info' : 'debug'),
  redact: {
    paths: REDACT_PATHS,
    censor: '[REDACTED]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
};

// In development, pipe through pino-pretty for human-readable console
// output. In production, emit plain JSON lines to stdout so log shippers
// (e.g. Vector, Fluent Bit, CloudWatch agent) can parse them without a
// transform step.
//
// Deliberately NOT using pino's `transport` option here: that mechanism
// spawns pino-pretty in a worker thread and resolves it as a file path at
// runtime, which breaks once this module is bundled by webpack (as it is
// inside Next.js route handlers/server components) — the worker thread's
// module resolution can't find `pino-pretty` inside the bundle and the
// whole process crashes with "the worker thread exited". Passing a
// `pino-pretty` stream directly as pino's second constructor argument runs
// the formatter synchronously, in-process, with no separate thread — this
// works identically under plain Node (the worker process) and under
// webpack bundling (Next.js).
const rootLogger = isProduction
  ? pino(basePinoOptions)
  : pino(
      basePinoOptions,
      pretty({
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      })
    );

/**
 * Creates a module-scoped logger with `{ module }` bound as a base field on
 * every log line, so log queries can filter by subsystem (e.g. "worker",
 * "upload-route", "llm-client") without each call site repeating it.
 */
export function createLogger(module: string): pino.Logger {
  return rootLogger.child({ module });
}

/** Generates a fresh correlation ID for tracing a request/job across logs. */
export function generateCorrelationId(): string {
  return randomUUID();
}

export type Logger = pino.Logger;
