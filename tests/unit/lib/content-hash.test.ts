import { hashVideoContent } from '@/lib/content-hash';

describe('hashVideoContent', () => {
  it('is deterministic: hashing the same buffer twice produces the same hash', async () => {
    const buffer = Buffer.from('some video bytes, or a reasonable stand-in for them');

    const hash1 = await hashVideoContent(buffer);
    const hash2 = await hashVideoContent(buffer);

    expect(hash1).toBe(hash2);
  });

  it('produces different hashes for different buffers', async () => {
    const bufferA = Buffer.from('video A content');
    const bufferB = Buffer.from('video B content');

    const hashA = await hashVideoContent(bufferA);
    const hashB = await hashVideoContent(bufferB);

    expect(hashA).not.toBe(hashB);
  });

  it('returns a 64-character lowercase hex string (SHA-256 hex digest)', async () => {
    const hash = await hashVideoContent(Buffer.from('anything'));

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
