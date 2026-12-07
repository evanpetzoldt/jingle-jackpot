import { describe, expect, it } from 'vitest';
import {
  applySecurityHeaders, clientIp, CSP_HEADER, RateLimiter, requireStrongAdminKey, verifySecret,
} from '../server/security';

describe('verifySecret', () => {
  it('accepts matching strings and rejects mismatches, empty secrets, and non-strings', () => {
    expect(verifySecret('top-secret-key', 'top-secret-key')).toBe(true);
    expect(verifySecret('wrong', 'top-secret-key')).toBe(false);
    expect(verifySecret('top-secret-ke', 'top-secret-key')).toBe(false);
    expect(verifySecret('', '')).toBe(false);
    expect(verifySecret(null, 'top-secret-key')).toBe(false);
    expect(verifySecret(12345678, '12345678')).toBe(false);
    expect(verifySecret({ toString: () => 'top-secret-key' }, 'top-secret-key')).toBe(false);
  });
});

describe('requireStrongAdminKey', () => {
  it('allows fallback to "changeme" outside production', () => {
    expect(requireStrongAdminKey(undefined, false)).toBe('changeme');
    expect(requireStrongAdminKey('   ', false)).toBe('changeme');
    expect(requireStrongAdminKey('dev', false)).toBe('dev');
  });

  it('rejects missing, default, or short keys in production and trims valid ones', () => {
    expect(() => requireStrongAdminKey(undefined, true)).toThrow(/ADMIN_KEY/);
    expect(() => requireStrongAdminKey('', true)).toThrow(/ADMIN_KEY/);
    expect(() => requireStrongAdminKey('changeme', true)).toThrow(/ADMIN_KEY/);
    expect(() => requireStrongAdminKey('short7', true)).toThrow(/ADMIN_KEY/);
    expect(requireStrongAdminKey('  valid-prod-key  ', true)).toBe('valid-prod-key');
  });
});

describe('RateLimiter', () => {
  it('enforces max hits per sliding window and clears on expiry or reset', () => {
    let now = 10_000;
    const rl = new RateLimiter(3, 1_000, () => now);

    expect(rl.isLimited('ip1')).toBe(false);
    expect(rl.take('ip1')).toBe(true);
    expect(rl.take('ip1')).toBe(true);
    expect(rl.take('ip1')).toBe(true);
    expect(rl.isLimited('ip1')).toBe(true);
    expect(rl.take('ip1')).toBe(false);

    // Other keys remain independent.
    expect(rl.take('ip2')).toBe(true);

    // Advance past window expiry.
    now += 1_001;
    expect(rl.isLimited('ip1')).toBe(false);
    expect(rl.take('ip1')).toBe(true);

    rl.reset('ip1');
    expect(rl.take('ip1')).toBe(true);
    expect(rl.take('ip1')).toBe(true);
    expect(rl.take('ip1')).toBe(true);
    expect(rl.take('ip1')).toBe(false);
  });

  it('bounds memory by pruning stale keys and evicting oldest when maxKeys is reached', () => {
    let now = 1_000;
    const rl = new RateLimiter(2, 500, () => now, 3);
    expect(rl.take('k1')).toBe(true);
    expect(rl.take('k1')).toBe(true);
    expect(rl.take('k2')).toBe(true);
    expect(rl.take('k3')).toBe(true);
    // Adding k4 within the same window evicts oldest (k1).
    expect(rl.take('k4')).toBe(true);
    expect(rl.take('k1')).toBe(true); // k1's prior count was evicted
  });
});

describe('clientIp', () => {
  it('ignores proxy headers when trustProxy is false', () => {
    const ip = clientIp(
      { 'fly-client-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1' },
      '127.0.0.1',
      false,
    );
    expect(ip).toBe('127.0.0.1');
  });

  it('prefers Fly-Client-IP, otherwise uses rightmost X-Forwarded-For when trustProxy is true', () => {
    expect(
      clientIp(
        { 'fly-client-ip': ' 203.0.113.5 ', 'x-forwarded-for': '1.2.3.4, 203.0.113.9' },
        '10.0.0.1',
        true,
      ),
    ).toBe('203.0.113.5');

    // Spoofed leftmost value in X-Forwarded-For must not override proxy-appended rightmost IP.
    expect(
      clientIp({ 'x-forwarded-for': '127.0.0.1, 198.51.100.42' }, '10.0.0.1', true),
    ).toBe('198.51.100.42');

    expect(clientIp({}, undefined, true)).toBe('unknown');
  });
});

describe('applySecurityHeaders', () => {
  it('sets expected baseline security headers including CSP', () => {
    const headers: Record<string, string> = {};
    applySecurityHeaders({ setHeader: (k, v) => { headers[k] = v; } });
    expect(headers).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': CSP_HEADER,
    });
  });
});
