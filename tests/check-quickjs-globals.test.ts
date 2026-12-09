import { describe, expect, it } from 'vitest';
import { scanSourceForUnguardedGlobals } from '../scripts/check-quickjs-globals.js';

describe('scanSourceForUnguardedGlobals', () => {
  it('flags unguarded references to setInterval, URL, Buffer, and fetch', () => {
    const code = `
      const id = setInterval(() => {}, 10);
      export function parse(base: string) {
        return new URL('/a', base).toString();
      }
      export function encode(s: string) {
        return Buffer.from(s).toString('base64');
      }
    `;
    const violations = scanSourceForUnguardedGlobals(code, 'bad.ts');
    expect(violations.map((v) => v.identifier)).toEqual(['setInterval', 'URL', 'Buffer']);
  });

  it('allows typeof-guarded branches, ternary guards, logical-AND guards, and non-value positions', () => {
    const code = `
      type UrlShape = URL;
      const obj = {
        URL: typeof URL !== 'undefined' ? URL : undefined,
        fetch: (x: string) => x,
      };
      obj.fetch('ok');

      export function safeResolve(base: string, loc: string) {
        if (typeof URL !== 'undefined') {
          return new URL(loc, base).toString();
        }
        return loc;
      }

      export function safeInterval(cb: () => void) {
        if (typeof setInterval !== 'undefined' && typeof clearInterval !== 'undefined') {
          const id = setInterval(cb, 50);
          clearInterval(id);
        }
        return typeof btoa === 'function' && btoa('hi');
      }
    `;
    const violations = scanSourceForUnguardedGlobals(code, 'good.ts');
    expect(violations).toEqual([]);
  });

  it('flags negative typeof guards when restricted global is called inside undefined branch', () => {
    const code = `
      if (typeof URL === 'undefined') {
        new URL('/a', 'https://example.com');
      }
    `;
    const violations = scanSourceForUnguardedGlobals(code, 'neg.ts');
    expect(violations.map((v) => v.identifier)).toEqual(['URL']);
  });

  it('does not flag shadowed local parameters or variables', () => {
    const code = `
      export function handle(fetch: (url: string) => void, process: { ok: boolean }) {
        fetch('https://example.com');
        return process.ok;
      }
    `;
    expect(scanSourceForUnguardedGlobals(code, 'shadow.ts')).toEqual([]);
  });
});
