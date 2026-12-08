import { describe, expect, it } from 'vitest';
import type { LxRequestFn } from '../src/core/types.js';
import { verifyPlayableUrl } from '../src/core/verifier.js';

function mockLxRequest(
  handler: (url: string, opts: Record<string, unknown>) => { statusCode: number; headers?: Record<string, string>; err?: Error },
): LxRequestFn {
  return (url, opts, cb) => {
    const res = handler(url, opts);
    if (res.err) {
      cb(res.err, { statusCode: 0, headers: {}, body: '' });
      return;
    }
    cb(null, { statusCode: res.statusCode, headers: res.headers || {}, body: '' });
  };
}

describe('verifyPlayableUrl', () => {
  it('rejects non-http URLs and trial patterns', async () => {
    const req = mockLxRequest(() => ({ statusCode: 200 }));
    expect((await verifyPlayableUrl('', req)).valid).toBe(false);
    expect((await verifyPlayableUrl('ftp://a.com/1.mp3', req)).valid).toBe(false);
    expect((await verifyPlayableUrl('https://cdn.example.com/preview/1.mp3', req)).valid).toBe(false);
  });

  it('rejects small trial clips under minAudioBytes', async () => {
    const req = mockLxRequest(() => ({
      statusCode: 200,
      headers: { 'content-length': '185000' },
    }));
    const res = await verifyPlayableUrl('https://cdn.example.com/song.mp3', req, { minAudioBytes: 500_000 });
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('trial_clip');
  });

  it('falls back to GET Range when HEAD returns 405', async () => {
    const req = mockLxRequest((_url, opts) => {
      if (opts.method === 'HEAD') return { statusCode: 405 };
      return { statusCode: 206, headers: { 'content-range': 'bytes 0-1/9151000' } };
    });
    const res = await verifyPlayableUrl('https://cdn.example.com/song.flac', req);
    expect(res.valid).toBe(true);
    expect(res.bytes).toBe(9151000);
  });

  it('rejects 403/404 responses', async () => {
    const req = mockLxRequest(() => ({ statusCode: 403 }));
    const res = await verifyPlayableUrl('https://cdn.example.com/song.mp3', req);
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('http_403');
  });

  it('fails open when HEAD probe times out', async () => {
    const req = mockLxRequest(() => ({ statusCode: 0, err: new Error('probe_timeout') }));
    const res = await verifyPlayableUrl('https://cdn.example.com/song.mp3', req);
    expect(res.valid).toBe(true);
    expect(res.reason).toBe('probe_timeout_pass');
  });
});
