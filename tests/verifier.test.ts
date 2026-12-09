import { describe, expect, it } from 'vitest';
import type { LxRequestFn } from '../src/core/types.js';
import { resolveLocation, verifyPlayableUrl } from '../src/core/verifier.js';

function mockLxRequest(
  handler: (url: string, opts: Record<string, unknown>) => {
    statusCode: number;
    headers?: Record<string, string>;
    body?: unknown;
    err?: Error;
  },
): LxRequestFn {
  return (url, opts, cb) => {
    const res = handler(url, opts);
    if (res.err) {
      cb(res.err, { statusCode: 0, headers: {}, body: '' });
      return;
    }
    cb(null, { statusCode: res.statusCode, headers: res.headers || {}, body: res.body ?? '' });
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
      headers: { 'content-length': '185000', 'content-type': 'audio/mpeg' },
    }));
    const res = await verifyPlayableUrl('https://cdn.example.com/song.mp3', req, { minAudioBytes: 500_000 });
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('trial_clip');
  });

  it('falls back to GET Range when HEAD returns 405', async () => {
    const req = mockLxRequest((_url, opts) => {
      if (opts.method === 'HEAD') return { statusCode: 405 };
      return { statusCode: 206, headers: { 'content-range': 'bytes 0-1/9151000', 'content-type': 'audio/flac' } };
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

  it('rejects fake 200 JSON relay errors (kg.php scenario)', async () => {
    const req = mockLxRequest(() => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: { code: 201, msg: 'error' },
    }));
    const res = await verifyPlayableUrl('https://music.haitangw.cc/kgqq/kg.php?id=abc', req);
    expect(res.valid).toBe(false);
    expect(res.reason).toContain('non_audio_content_type');
  });

  it('rejects HTTP 200 responses whose body looks like HTML or JSON even without mime header', async () => {
    const req = mockLxRequest(() => ({
      statusCode: 200,
      headers: {},
      body: '{"code":201,"msg":"error"}',
    }));
    const res = await verifyPlayableUrl('https://cdn.example.com/song.mp3', req);
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('non_audio_body');
  });

  it('rejects broken 302 redirects (qq.php scenario)', async () => {
    const req = mockLxRequest(() => ({
      statusCode: 302,
      headers: { location: 'http://wx.music.tc.qq.com/&redirect=1' },
    }));
    const res = await verifyPlayableUrl('http://175.27.166.236/kgqq/qq.php?id=001', req);
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('bad_redirect');
  });

  it('follows valid 302 redirects to playable audio', async () => {
    const req = mockLxRequest((url): { statusCode: number; headers?: Record<string, string> } => {
      if (url.includes('qq.php')) {
        return { statusCode: 302, headers: { location: 'https://cdn.example.com/real.mp3' } };
      }
      return {
        statusCode: 206,
        headers: { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-1/4200000' },
      };
    });
    const res = await verifyPlayableUrl('http://175.27.166.236/kgqq/qq.php?id=002', req);
    expect(res.valid).toBe(true);
    expect(res.bytes).toBe(4200000);
  });

  it('fails closed on probe timeout and network errors across CDN, raw IP, and .php relay URLs', async () => {
    const timeoutReq = mockLxRequest(() => ({ statusCode: 0, err: new Error('probe_timeout') }));
    const cdnTimeout = await verifyPlayableUrl('https://cdn.example.com/song.mp3', timeoutReq);
    expect(cdnTimeout.valid).toBe(false);
    expect(cdnTimeout.reason).toBe('probe_timeout');

    const rawIpTimeout = await verifyPlayableUrl('http://106.0.55.102/2026-11-22-150024_110711.mp3', timeoutReq);
    expect(rawIpTimeout.valid).toBe(false);
    expect(rawIpTimeout.reason).toBe('probe_timeout');

    const relayTimeout = await verifyPlayableUrl('https://relay.example.com/qq.php?id=1', timeoutReq);
    expect(relayTimeout.valid).toBe(false);
    expect(relayTimeout.reason).toContain('relay_probe_err(');

    const resetReq = mockLxRequest(() => ({ statusCode: 0, err: new Error('socket hang up') }));
    const rawIpReset = await verifyPlayableUrl('http://106.0.55.102/2026-11-22-150024_110711.mp3', resetReq);
    expect(rawIpReset.valid).toBe(false);
    expect(rawIpReset.reason).toBe('probe_network_err(socket hang up)');
  });

  it('blocks QQ Music RS02 60-second trial URLs at Level 1', async () => {
    const req = mockLxRequest(() => ({ statusCode: 200 }));
    const res = await verifyPlayableUrl(
      'http://ws.stream.qqmusic.qq.com/RS020020UhY82Uhzvq.mp3?guid=api.vkeys.cn&vkey=abc',
      req,
    );
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('trial_url_pattern');
  });

  it('uses interval duration to reject 60s trials (960KB on 04:47) while never false-blocking short tracks (176KB on 00:11)', async () => {
    const req960 = mockLxRequest(() => ({
      statusCode: 200,
      headers: { 'content-type': 'audio/mpeg', 'content-length': '960887' },
    }));
    // 04:47 (287s) -> minBytes = 2,009,000 -> 960KB is rejected as a trial clip
    const resTrial = await verifyPlayableUrl('https://cdn.example.com/M5000020UhY82Uhzvq.mp3', req960, {
      interval: '04:47',
    });
    expect(resTrial.valid).toBe(false);
    expect(resTrial.reason).toContain('trial_clip');

    // Without interval -> falls back to 500KB default
    const resNoInterval = await verifyPlayableUrl('https://cdn.example.com/M5000020UhY82Uhzvq.mp3', req960);
    expect(resNoInterval.valid).toBe(true);

    // 00:11 (11s) genuine short track at 176KB -> minBytes = 44,000 -> must pass!
    const reqShort = mockLxRequest(() => ({
      statusCode: 200,
      headers: { 'content-type': 'audio/mpeg', 'content-length': '180777' },
    }));
    const resShort = await verifyPlayableUrl('https://cdn.example.com/short.mp3', reqShort, {
      interval: '00:11',
    });
    expect(resShort.valid).toBe(true);
  });

  it('resolves redirect locations and verifies 302 redirects even when global URL is undefined', async () => {
    const g = globalThis as Record<string, unknown>;
    const origURL = g.URL;
    g.URL = undefined;

    try {
      expect(resolveLocation('https://relay.example.com/api/v1/track?id=1', 'https://cdn.example.com/a.mp3')).toBe(
        'https://cdn.example.com/a.mp3',
      );
      expect(resolveLocation('https://relay.example.com/api/v1/track?id=1', '//cdn.example.com/b.mp3')).toBe(
        'https://cdn.example.com/b.mp3',
      );
      expect(resolveLocation('https://relay.example.com/api/v1/track?id=1', '/audio/c.mp3?token=xyz')).toBe(
        'https://relay.example.com/audio/c.mp3?token=xyz',
      );
      expect(resolveLocation('https://relay.example.com/api/v1/track?id=1', 'stream/d.mp3')).toBe(
        'https://relay.example.com/api/v1/stream/d.mp3',
      );

      const req = mockLxRequest((url): { statusCode: number; headers?: Record<string, string> } => {
        if (url === 'https://relay.example.com/api/v1/track?id=1') {
          return { statusCode: 302, headers: { location: '/audio/real.mp3' } };
        }
        if (url === 'https://relay.example.com/audio/real.mp3') {
          return { statusCode: 302, headers: { location: '//cdn.example.com/final.mp3' } };
        }
        if (url === 'https://cdn.example.com/final.mp3') {
          return {
            statusCode: 206,
            headers: { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-1/4200000' },
          };
        }
        return { statusCode: 404 };
      });

      const res = await verifyPlayableUrl('https://relay.example.com/api/v1/track?id=1', req);
      expect(res.valid).toBe(true);
      expect(res.bytes).toBe(4200000);
    } finally {
      g.URL = origURL;
    }
  });
});
