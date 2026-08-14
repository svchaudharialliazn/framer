import fs from 'fs/promises';
import os from 'os';
import path from 'path';

/**
 * `src/lib/yt-dlp.ts` calls `execFile` from `child_process` directly
 * (callback style, not promisified) — mock it as a plain jest.fn() that
 * invokes its callback, following the same module-mock pattern as
 * video-processing's ffmpeg tests.
 *
 * `fs/promises` is deliberately NOT mocked here: mocking it proved
 * unreliable to intercept in this project's Next.js/Jest/Babel setup (the
 * module under test's own `import { readdir } from 'fs/promises'` did not
 * resolve to the mock factory's replacement, verified independently of this
 * file). Instead, these tests use a real temp directory and either leave it
 * empty or drop a real file into it before calling `downloadVideoViaYtDlp`,
 * so the function's real (unmocked) `readdir` call behaves correctly
 * against real filesystem state.
 */
jest.mock('child_process', () => ({
  execFile: jest.fn(),
}));

import { downloadVideoViaYtDlp } from '@/lib/yt-dlp';
import { UploadValidationError } from '@/lib/errors';

const mockExecFile = require('child_process').execFile as jest.Mock;

function mockExecFileSuccess(stdout = '', stderr = ''): void {
  mockExecFile.mockImplementation((_bin, _args, _opts, callback) => {
    callback(null, stdout, stderr);
    return { kill: jest.fn() };
  });
}

function mockExecFileFailure(err: Error, stderr = ''): void {
  mockExecFile.mockImplementation((_bin, _args, _opts, callback) => {
    callback(err, '', stderr);
    return { kill: jest.fn() };
  });
}

describe('downloadVideoViaYtDlp', () => {
  const originalYtDlpPath = process.env.YTDLP_PATH;
  let tmpDir: string;

  beforeEach(async () => {
    mockExecFile.mockReset();
    delete process.env.YTDLP_PATH;
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reframe-ytdlp-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  afterAll(() => {
    process.env.YTDLP_PATH = originalYtDlpPath;
  });

  it('resolves with the downloaded file path on success', async () => {
    mockExecFileSuccess();
    await fs.writeFile(path.join(tmpDir, 'source.mp4'), 'fake video bytes');

    const result = await downloadVideoViaYtDlp('https://example.com/watch', tmpDir);

    expect(result).toBe(path.join(tmpDir, 'source.mp4'));
    expect(mockExecFile).toHaveBeenCalledWith(
      'yt-dlp',
      expect.arrayContaining(['https://example.com/watch']),
      expect.any(Object),
      expect.any(Function)
    );
  });

  it('uses YTDLP_PATH as the binary when set', async () => {
    process.env.YTDLP_PATH = '/custom/path/yt-dlp';
    mockExecFileSuccess();
    await fs.writeFile(path.join(tmpDir, 'source.webm'), 'fake video bytes');

    await downloadVideoViaYtDlp('https://example.com/watch', tmpDir);

    expect(mockExecFile).toHaveBeenCalledWith(
      '/custom/path/yt-dlp',
      expect.any(Array),
      expect.any(Object),
      expect.any(Function)
    );
  });

  it('throws a URL_FETCH_FAILED UploadValidationError on a non-zero exit', async () => {
    mockExecFileFailure(new Error('yt-dlp: unsupported URL'));

    await expect(downloadVideoViaYtDlp('https://example.com/bad', tmpDir)).rejects.toMatchObject({
      errorCode: 'URL_FETCH_FAILED',
    });
  });

  it('throws URL_FETCH_FAILED if yt-dlp reports success but produces no output file', async () => {
    mockExecFileSuccess(); // succeeds, but tmpDir stays empty — no "source.*" file written

    await expect(downloadVideoViaYtDlp('https://example.com/watch', tmpDir)).rejects.toBeInstanceOf(
      UploadValidationError
    );
  });
});
