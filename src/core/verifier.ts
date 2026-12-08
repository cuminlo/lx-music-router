import type { LxHttpResponse, LxRequestFn } from './types.js';

export interface VerifyOptions {
  timeoutMs?: number;
  minAudioBytes?: number;
  enableStreamVerify?: boolean;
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
];

function parseTotalLength(headers: Record<string, string>): number {
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers || {})) {
    normalized[k.toLowerCase()] = String(v);
  }
  const contentRange = normalized['content-range'];
  if (contentRange) {
    const slashPart = contentRange.split('/')[1];
    const parsed = parseInt(slashPart || '', 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const contentLength = normalized['content-length'];
  if (contentLength) {
    const parsed = parseInt(contentLength, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return -1;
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

/**
 * Validates a resolved audio URL against format, known trial patterns,
 * HTTP status codes, and minimum byte length (to reject 30s preview clips).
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
  const minBytes = options.minAudioBytes ?? 500_000;
  const baseHeaders = { 'User-Agent': 'Mozilla/5.0' };

  try {
    const headResp = await execLxRequest(
      lxRequest,
      cleanUrl,
      { method: 'HEAD', headers: baseHeaders },
      timeoutMs,
    );

    if (headResp.statusCode === 200 || headResp.statusCode === 206) {
      const bytes = parseTotalLength(headResp.headers);
      if (bytes > 0 && bytes < minBytes) {
        return {
          valid: false,
          reason: `trial_clip(${Math.round(bytes / 1024)}KB)`,
          bytes,
          statusCode: headResp.statusCode,
        };
      }
      return { valid: true, reason: 'head_ok', bytes, statusCode: headResp.statusCode };
    }

    if (headResp.statusCode === 405 || headResp.statusCode === 501) {
      const rangeResp = await execLxRequest(
        lxRequest,
        cleanUrl,
        { method: 'GET', headers: { ...baseHeaders, Range: 'bytes=0-1' } },
        timeoutMs,
      );
      if (rangeResp.statusCode === 200 || rangeResp.statusCode === 206) {
        const bytes = parseTotalLength(rangeResp.headers);
        if (bytes > 0 && bytes < minBytes) {
          return {
            valid: false,
            reason: `trial_clip(${Math.round(bytes / 1024)}KB)`,
            bytes,
            statusCode: rangeResp.statusCode,
          };
        }
        return { valid: true, reason: 'range_ok', bytes, statusCode: rangeResp.statusCode };
      }
      return {
        valid: false,
        reason: `http_${rangeResp.statusCode}`,
        statusCode: rangeResp.statusCode,
      };
    }

    if (headResp.statusCode >= 400) {
      return {
        valid: false,
        reason: `http_${headResp.statusCode}`,
        statusCode: headResp.statusCode,
      };
    }

    return { valid: true, reason: 'probe_inconclusive_pass', statusCode: headResp.statusCode };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Fail-open when CDN blocks HEAD/Range or probe times out to avoid false rejections
    if (msg === 'probe_timeout' || /abort|timeout/i.test(msg)) {
      return { valid: true, reason: 'probe_timeout_pass' };
    }
    return { valid: true, reason: 'probe_error_pass' };
  }
}
