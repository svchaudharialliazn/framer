/**
 * Domain exception hierarchy for Reframe.
 *
 * All errors that should be surfaced to API clients extend `AppError` and
 * carry an `httpStatus` + `errorCode`. `toClientResponse()` is the ONLY
 * sanctioned way to turn one of these into a response body — it never
 * includes a stack trace or any internal detail beyond the message the
 * error was constructed with.
 */
export abstract class AppError extends Error {
  abstract readonly httpStatus: number;
  abstract readonly errorCode: string;

  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }

  toClientResponse(): { error: { code: string; message: string } } {
    return {
      error: {
        code: this.errorCode,
        message: this.message,
      },
    };
  }
}

/**
 * Upload rejected before a job was ever created: wrong mime type, file too
 * large, or video duration exceeds the caller's tier limit. `errorCode` is
 * supplied by the caller since the same class covers several distinct
 * validation failures.
 */
export class UploadValidationError extends AppError {
  readonly httpStatus = 400;
  readonly errorCode: string;

  constructor(
    message: string,
    errorCode: 'INVALID_FILE_TYPE' | 'FILE_TOO_LARGE' | 'DURATION_EXCEEDED' | 'URL_FETCH_FAILED'
  ) {
    super(message);
    this.errorCode = errorCode;
  }
}

/**
 * Thrown when an upload's content hash matches a job the same user already
 * has on file (see the `@@unique([userId, contentHash])` constraint on
 * Job). Carries the existing job's id so the client can redirect straight
 * to its result instead of re-processing.
 */
export class DuplicateJobError extends AppError {
  readonly httpStatus = 409;
  readonly errorCode = 'DUPLICATE_JOB';
  readonly existingJobId: string;

  constructor(message: string, existingJobId: string) {
    super(message);
    this.existingJobId = existingJobId;
  }
}

/**
 * Per-user/per-IP rate limit exceeded. This is a normal, expected condition
 * under load and clients are expected to back off and retry.
 */
export class RateLimitError extends AppError {
  readonly httpStatus = 429;
  readonly errorCode = 'RATE_LIMITED';
  readonly retryAfterSec?: number;

  constructor(message: string, retryAfterSec?: number) {
    super(message);
    this.retryAfterSec = retryAfterSec;
  }
}

/**
 * The global daily spend ceiling check could not be performed (Redis
 * outage) or the ceiling has been reached. This is deliberately a 503, not
 * a 429: per the project's fail-closed design, an inability to verify the
 * spend ceiling is treated as a service-unavailable condition rather than a
 * normal per-caller rate limit.
 */
export class SpendCeilingError extends AppError {
  readonly httpStatus = 503;
  readonly errorCode = 'SPEND_CEILING_UNAVAILABLE';
}

/** User has no monthly credits remaining and is not eligible for another run. */
export class InsufficientCreditsError extends AppError {
  readonly httpStatus = 402;
  readonly errorCode = 'INSUFFICIENT_CREDITS';
}

/** Generic failure while running the analysis pipeline (extraction, ffmpeg, etc). */
export class ProcessingError extends AppError {
  readonly httpStatus = 500;
  readonly errorCode = 'PROCESSING_ERROR';
}

/** The LLM returned a response that failed schema validation or was otherwise unusable. */
export class LLMResponseError extends AppError {
  readonly httpStatus = 502;
  readonly errorCode = 'LLM_INVALID_RESPONSE';
}

/**
 * Used uniformly for BOTH "resource doesn't exist" AND "resource exists but
 * the caller doesn't own it". Deliberately there is no separate
 * ForbiddenError for ownership checks on job/result endpoints — returning a
 * different status for "not yours" vs. "doesn't exist" would let a caller
 * enumerate other users' job ids. Call sites should log the real reason via
 * the logger at WARN level before throwing this.
 */
export class NotFoundError extends AppError {
  readonly httpStatus = 404;
  readonly errorCode = 'NOT_FOUND';
}

/**
 * Converts any thrown value into a safe HTTP response shape. Unknown
 * (non-AppError) errors are collapsed into a generic 500 so internal
 * messages/stack traces never reach a client.
 */
export function toHttpResponse(err: unknown): {
  status: number;
  body: { error: { code: string; message: string } };
} {
  if (err instanceof AppError) {
    return {
      status: err.httpStatus,
      body: err.toClientResponse(),
    };
  }

  return {
    status: 500,
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal Server Error',
      },
    },
  };
}
