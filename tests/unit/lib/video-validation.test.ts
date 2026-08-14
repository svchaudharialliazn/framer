import { promisify } from 'util';

/**
 * `src/lib/video-validation.ts` calls `execFile` from `child_process` only
 * through `promisify(execFile)`. Node's real `child_process.execFile` has a
 * custom `util.promisify.custom` implementation that resolves to
 * `{ stdout, stderr }` (rather than promisify's generic single-value
 * behavior) — so our mock must replicate that by attaching a
 * `[promisify.custom]` property to the mocked `execFile`, or
 * `promisify(execFile)` inside the module under test won't behave like the
 * async function we intend to control from tests.
 */
jest.mock('child_process', () => {
  const nodeUtil = require('util');
  const mockExecFileAsync = jest.fn();
  const execFile = jest.fn();
  Object.defineProperty(execFile, nodeUtil.promisify.custom, {
    value: mockExecFileAsync,
    enumerable: true,
    configurable: true,
  });
  return { execFile };
});

jest.mock('fs/promises', () => ({
  writeFile: jest.fn().mockResolvedValue(undefined),
  unlink: jest.fn().mockResolvedValue(undefined),
}));

import { execFile } from 'child_process';
import { validateVideoFile } from '@/lib/video-validation';
import { UploadValidationError } from '@/lib/errors';
import { config } from '@/lib/config';

const mockExecFileAsync = (execFile as unknown as Record<symbol, jest.Mock>)[
  promisify.custom as unknown as symbol
];

function ffprobeStdout(durationSec: number): { stdout: string; stderr: string } {
  return {
    stdout: JSON.stringify({ format: { duration: String(durationSec) } }),
    stderr: '',
  };
}

describe('validateVideoFile', () => {
  beforeEach(() => {
    mockExecFileAsync.mockReset();
    (execFile as unknown as jest.Mock).mockClear();
  });

  it('throws FILE_TOO_LARGE for a buffer larger than config.MAX_UPLOAD_SIZE_MB, without calling execFile', async () => {
    const oversizedBuffer = Buffer.alloc((config.MAX_UPLOAD_SIZE_MB + 1) * 1024 * 1024);

    let caught: unknown;
    try {
      await validateVideoFile(oversizedBuffer, 'video/mp4');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(UploadValidationError);
    expect(caught).toMatchObject({ errorCode: 'FILE_TOO_LARGE' });
    expect(mockExecFileAsync).not.toHaveBeenCalled();
  });

  it('throws INVALID_FILE_TYPE for an unsupported mime type, without calling execFile', async () => {
    const buffer = Buffer.from('small valid-size buffer');

    await expect(validateVideoFile(buffer, 'application/pdf')).rejects.toMatchObject({
      errorCode: 'INVALID_FILE_TYPE',
    });

    expect(mockExecFileAsync).not.toHaveBeenCalled();
  });

  it('resolves with { durationSec } for a valid size/mimetype under the duration limit', async () => {
    const buffer = Buffer.from('small valid video buffer');
    mockExecFileAsync.mockResolvedValueOnce(ffprobeStdout(45.231));

    const result = await validateVideoFile(buffer, 'video/mp4');

    expect(result).toEqual({ durationSec: 45.231 });
  });

  it('throws DURATION_EXCEEDED when the probed duration exceeds config.FREE_TIER_MAX_VIDEO_SECONDS', async () => {
    const buffer = Buffer.from('small valid video buffer');
    mockExecFileAsync.mockResolvedValueOnce(
      ffprobeStdout(config.FREE_TIER_MAX_VIDEO_SECONDS + 10)
    );

    await expect(validateVideoFile(buffer, 'video/mp4')).rejects.toMatchObject({
      errorCode: 'DURATION_EXCEEDED',
    });
  });

  it('throws INVALID_FILE_TYPE when ffprobe itself fails (treat unprobeable file as invalid)', async () => {
    const buffer = Buffer.from('small valid video buffer');
    mockExecFileAsync.mockRejectedValueOnce(new Error('ffprobe exploded'));

    await expect(validateVideoFile(buffer, 'video/mp4')).rejects.toMatchObject({
      errorCode: 'INVALID_FILE_TYPE',
    });
  });
});
