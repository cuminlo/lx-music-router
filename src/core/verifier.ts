import type { LxHttpResponse, LxRequestFn } from './types.js';

export interface VerifyOptions {
  timeoutMs?: number;
  minAudioBytes?: number;
  interval?: string;
  enableStreamVerify?: boolean;
  maxRedirects?: number;
}

export interface VerifyResult {
  valid: boolean;
  reason: string;
  bytes?: number;
  statusCode?: number;
}

const TRIAL_URL_PATTERNS: readonly RegExp[] = [
  /trial/i,
  /preview/i,
  /audition/i,
  /sample[_-]?30/i,
  /\/00000000\./i,
  /\/RS02[0-9A-Za-z]+\.mp3/i,
];

export function parseDurationSeconds(interval?: string): number | null {
  if (!interval || typeof interval !== 'string') return null;
  const parts = interval.trim().split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function computeMinAudioBytes(interval?: string, fallbackMinBytes = 500_000): number {
  const sec = parseDurationSeconds(interval);
  if (sec === null || sec <= 0) return fallbackMinBytes;
  if (sec <= 70) {
    // Allow short instrumental/ringtone tracks (~11s => ~176KB) without false positives
    return Math.max(16_000, Math.floor(sec * 4000));
  }
  // Normal tracks (>70s): ~56kbps floor blocks 30s/60s trial clips while sparing 64-128kbps full songs
  return Math.floor(sec * 7000);
}

const BROKEN_REDIRECT_PATTERNS: readonly RegExp[] = [
  /\/&redirect=/i,
  /^about:blank/i,
];

const NON_AUDIO_MIME_RE = /^(application\/(json|xml|xhtml\+xml|javascript)|text\/|image\/)/i;
const CLEAR_AUDIO_MIME_RE = /^(audio\/|application\/octet-stream)/i;
const PHP_RELAY_RE = /\.php(\?|$)/i;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

function normalizeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers || {})) {
    out[k.toLowerCase()] = String(v);
  }
  return out;
}

function parseTotalLength(headers: Record<string, string>): number {
  const contentRange = headers['content-range'];
  if (contentRange) {
    const slashPart = contentRange.split('/')[1];
    const parsed = parseInt(slashPart || '', 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const contentLength = headers['content-length'];
  if (contentLength) {
    const parsed = parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return -1;
}

function isNonAudioBody(body: unknown): boolean {
  if (body === null || body === undefined || body === '') return false;
  if (typeof body === 'string') {
    const trimmed = body.trim();
    return trimmed.startsWith('{') || trimmed.startsWith('<');
  }
  if (typeof body === 'object' && !ArrayBuffer.isView(body) && !(body instanceof ArrayBuffer)) {
    return true;
  }
  return false;
}

export function resolveLocation(baseUrl: string, location: string): string | null {
  const trimmed = location.trim();
  if (!trimmed) return null;
  if (typeof URL !== 'undefined') {
    try {
      return new URL(trimmed, baseUrl).toString();
    } catch {
      return null;
    }
  }

  // Fallback for minimal JS runtimes without global URL (e.g. QuickJS on LX Music Mobile)
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const match = baseUrl.trim().match(/^(https?:)(\/\/[^/?#]+)(\/[^?#]*)?/i);
  if (!match) return null;
  const protocol = match[1];
  const host = match[2];
  const pathname = match[3] || '/';

  if (trimmed.startsWith('//')) {
    return `${protocol}${trimmed}`;
  }
  if (trimmed.startsWith('/')) {
    return `${protocol}${host}${trimmed}`;
  }
  const lastSlash = pathname.lastIndexOf('/');
  const dir = lastSlash >= 0 ? pathname.slice(0, lastSlash + 1) : '/';
  return `${protocol}${host}${dir}${trimmed}`;
}

function execLxRequest(
  lxRequest: LxRequestFn,
  url: string,
  options: Record<string, unknown>,
  timeoutMs: number,
): Promise<LxHttpResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('probe_timeout'));
      }
    }, timeoutMs);

    try {
      lxRequest(url, { ...options, timeout: timeoutMs }, (err, resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) return reject(err);
        resolve(resp);
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

async function probeWithRedirects(
  lxRequest: LxRequestFn,
  startUrl: string,
  timeoutMs: number,
  maxRedirects: number,
): Promise<{ ok: true; resp: LxHttpResponse; headers: Record<string, string> } | { ok: false; reason: string; statusCode?: number }> {
  let currentUrl = startUrl;
  const baseHeaders = { 'User-Agent': 'Mozilla/5.0' };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let resp = await execLxRequest(
      lxRequest,
      currentUrl,
      { method: 'HEAD', headers: baseHeaders, follow_max: 0 },
      timeoutMs,
    );
    let headers = normalizeHeaders(resp.headers);

    if (REDIRECT_CODES.has(resp.statusCode)) {
      if (hop === maxRedirects) {
        return { ok: false, reason: 'too_many_redirects', statusCode: resp.statusCode };
      }
      const nextUrl = resolveLocation(currentUrl, headers.location || '');
      if (!nextUrl || BROKEN_REDIRECT_PATTERNS.some((pat) => pat.test(nextUrl))) {
        return { ok: false, reason: 'bad_redirect', statusCode: resp.statusCode };
      }
      currentUrl = nextUrl;
      continue;
    }

    const mime = (headers['content-type'] || '').split(';')[0].trim();
    const totalLen = parseTotalLength(headers);
    const needsRangeCheck =
      resp.statusCode === 405 ||
      resp.statusCode === 501 ||
      (resp.statusCode === 200 && totalLen <= 0 && !CLEAR_AUDIO_MIME_RE.test(mime));

    if (needsRangeCheck) {
      resp = await execLxRequest(
        lxRequest,
        currentUrl,
        { method: 'GET', headers: { ...baseHeaders, Range: 'bytes=0-1' }, follow_max: 0 },
        timeoutMs,
      );
      headers = normalizeHeaders(resp.headers);
      if (REDIRECT_CODES.has(resp.statusCode)) {
        if (hop === maxRedirects) {
          return { ok: false, reason: 'too_many_redirects', statusCode: resp.statusCode };
        }
        const nextUrl = resolveLocation(currentUrl, headers.location || '');
        if (!nextUrl || BROKEN_REDIRECT_PATTERNS.some((pat) => pat.test(nextUrl))) {
          return { ok: false, reason: 'bad_redirect', statusCode: resp.statusCode };
        }
        currentUrl = nextUrl;
        continue;
      }
    }

    return { ok: true, resp, headers };
  }

  return { ok: false, reason: 'too_many_redirects' };
}

/**
 * Validates a resolved audio URL against format, known trial patterns,
 * redirects, MIME Content-Type, response body sniffing, HTTP status codes,
 * and minimum byte length (to reject 30s preview clips and fake 200 JSON relays).
 */
export async function verifyPlayableUrl(
  url: unknown,
  lxRequest: LxRequestFn,
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  if (typeof url !== 'string' || !/^https?:\/\/\S+/i.test(url.trim())) {
    return { valid: false, reason: 'invalid_url' };
  }
  const cleanUrl = url.trim();
  for (const pat of TRIAL_URL_PATTERNS) {
    if (pat.test(cleanUrl)) {
      return { valid: false, reason: 'trial_url_pattern' };
    }
  }

  if (options.enableStreamVerify === false) {
    return { valid: true, reason: 'level1_ok' };
  }

  const timeoutMs = options.timeoutMs ?? 1500;
  const minBytes = computeMinAudioBytes(options.interval, options.minAudioBytes ?? 500_000);
  const maxRedirects = options.maxRedirects ?? 3;
  const isPhpRelay = PHP_RELAY_RE.test(cleanUrl);

  try {
    const probed = await probeWithRedirects(lxRequest, cleanUrl, timeoutMs, maxRedirects);
    if (!probed.ok) {
      return { valid: false, reason: probed.reason, statusCode: probed.statusCode };
    }

    const { resp, headers } = probed;
    if (resp.statusCode >= 400) {
      return { valid: false, reason: `http_${resp.statusCode}`, statusCode: resp.statusCode };
    }

    const contentType = (headers['content-type'] || '').split(';')[0].trim();
    if (contentType && NON_AUDIO_MIME_RE.test(contentType)) {
      return {
        valid: false,
        reason: `non_audio_content_type(${contentType})`,
        statusCode: resp.statusCode,
      };
    }

    if (isNonAudioBody(resp.body)) {
      return { valid: false, reason: 'non_audio_body', statusCode: resp.statusCode };
    }

    if (resp.statusCode === 200 || resp.statusCode === 206) {
      const bytes = parseTotalLength(headers);
      if (bytes > 0 && bytes < minBytes) {
        return {
          valid: false,
          reason: `trial_clip(${Math.round(bytes / 1024)}KB)`,
          bytes,
          statusCode: resp.statusCode,
        };
      }
      return { valid: true, reason: 'probe_ok', bytes, statusCode: resp.statusCode };
    }

    return { valid: false, reason: `http_${resp.statusCode}`, statusCode: resp.statusCode };
  } catch (err) {
    if (isPhpRelay) {
      const msg = err instanceof Error ? err.message : String(err);
      return { valid: false, reason: `relay_probe_err(${msg.slice(0, 24)})` };
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'probe_timeout' || /abort|timeout/i.test(msg)) {
      return { valid: true, reason: 'probe_timeout_pass' };
    }
    return { valid: true, reason: 'probe_error_pass' };
  }
}
