import {
  AppError,
  UploadValidationError,
  DuplicateJobError,
  RateLimitError,
  SpendCeilingError,
  InsufficientCreditsError,
  ProcessingError,
  LLMResponseError,
  NotFoundError,
  toHttpResponse,
} from '@/lib/errors';

/** Every concrete AppError subclass, paired with a factory to construct it and its expected errorCode. */
const errorCases: Array<{
  name: string;
  message: string;
  errorCode: string;
  make: (message: string) => AppError;
}> = [
  {
    name: 'UploadValidationError',
    message: 'File too large',
    errorCode: 'FILE_TOO_LARGE',
    make: (message) => new UploadValidationError(message, 'FILE_TOO_LARGE'),
  },
  {
    name: 'DuplicateJobError',
    message: 'Duplicate upload',
    errorCode: 'DUPLICATE_JOB',
    make: (message) => new DuplicateJobError(message, 'existing-job-id'),
  },
  {
    name: 'RateLimitError',
    message: 'Too many uploads',
    errorCode: 'RATE_LIMITED',
    make: (message) => new RateLimitError(message, 30),
  },
  {
    name: 'SpendCeilingError',
    message: 'Ceiling reached',
    errorCode: 'SPEND_CEILING_UNAVAILABLE',
    make: (message) => new SpendCeilingError(message),
  },
  {
    name: 'InsufficientCreditsError',
    message: 'No credits left',
    errorCode: 'INSUFFICIENT_CREDITS',
    make: (message) => new InsufficientCreditsError(message),
  },
  {
    name: 'ProcessingError',
    message: 'Processing blew up',
    errorCode: 'PROCESSING_ERROR',
    make: (message) => new ProcessingError(message),
  },
  {
    name: 'LLMResponseError',
    message: 'Bad LLM response',
    errorCode: 'LLM_INVALID_RESPONSE',
    make: (message) => new LLMResponseError(message),
  },
  {
    name: 'NotFoundError',
    message: 'Not found',
    errorCode: 'NOT_FOUND',
    make: (message) => new NotFoundError(message),
  },
];

describe('AppError subclasses toClientResponse()', () => {
  for (const { name, message, errorCode, make } of errorCases) {
    it(`${name} returns { error: { code, message } } and never a stack key`, () => {
      const err = make(message);
      const response = err.toClientResponse();

      expect(response).toEqual({ error: { code: errorCode, message } });
      expect(JSON.stringify(response)).not.toContain('stack');
      expect('stack' in response).toBe(false);
      expect('stack' in response.error).toBe(false);
    });
  }
});

describe('toHttpResponse', () => {
  for (const { name, message, errorCode, make } of errorCases) {
    it(`maps ${name} to { status: httpStatus, body: toClientResponse() }`, () => {
      const err = make(message);
      const { status, body } = toHttpResponse(err);

      expect(status).toBe(err.httpStatus);
      expect(body).toEqual(err.toClientResponse());
    });
  }

  it('collapses a plain Error into a generic safe 500 response, never leaking the internal message', () => {
    const err = new Error('some internal detail');

    const { status, body } = toHttpResponse(err);

    expect(status).toBe(500);
    expect(body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
    expect(JSON.stringify(body)).not.toContain('some internal detail');
  });

  it('collapses a thrown null into the same generic safe 500 shape without crashing', () => {
    const { status, body } = toHttpResponse(null);

    expect(status).toBe(500);
    expect(body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  });

  it('collapses a thrown raw string into the same generic safe 500 shape without crashing', () => {
    const { status, body } = toHttpResponse('a raw string thrown');

    expect(status).toBe(500);
    expect(body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
    expect(JSON.stringify(body)).not.toContain('a raw string thrown');
  });
});
