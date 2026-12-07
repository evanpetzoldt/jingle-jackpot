// Security primitives: constant-time secret verification, sliding-window rate limits, proxy-aware IP extraction, and HTTP headers.
import { createHash, timingSafeEqual } from 'node:crypto';

/** Constant-time equality check over SHA-256 digests so lengths never leak. */
export function verifySecret(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== 'string' || !expected) return false;
  const a = createHash('sha256').update(candidate).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Require a non-default, >=8-character admin key in production; fall back to "changeme" in dev. */
export function requireStrongAdminKey(rawKey: string | undefined, isProd: boolean): string {
  const key = (rawKey ?? '').trim();
  if (isProd) {
    if (!key || key === 'changeme' || key.length < 8) {
      throw new Error('ADMIN_KEY must be set to a strong secret (at least 8 characters, not "changeme") in production.');
    }
    return key;
  }
  return key || 'changeme';
}

/** Sliding-window rate limiter with bounded key cardinality. */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 10_000,
  ) {}

  private pruneKey(key: string, cutoff: number): number[] | undefined {
    const arr = this.hits.get(key);
    if (!arr) return undefined;
    const active = arr.filter((t) => t > cutoff);
    if (active.length === 0) {
      this.hits.delete(key);
      return undefined;
    }
    if (active.length !== arr.length) this.hits.set(key, active);
    return active;
  }

  private evictIfFull(cutoff: number) {
    if (this.hits.size < this.maxKeys) return;
    for (const k of [...this.hits.keys()]) this.pruneKey(k, cutoff);
    while (this.hits.size >= this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }

  /** Returns true if the key has already reached the limit within the current window. */
  isLimited(key: string): boolean {
    const cutoff = this.now() - this.windowMs;
    const arr = this.pruneKey(key, cutoff);
    return (arr?.length ?? 0) >= this.max;
  }

  /** Record an attempt if under the limit; returns false when rate-limited. */
  take(key: string): boolean {
    const t = this.now();
    const cutoff = t - this.windowMs;
    const arr = this.pruneKey(key, cutoff);
    if (arr && arr.length >= this.max) return false;
    if (!arr) this.evictIfFull(cutoff);
    const next = arr ? [...arr, t] : [t];
    // Refresh insertion order so active keys are evicted last.
    this.hits.delete(key);
    this.hits.set(key, next);
    return true;
  }

  /** Clear recorded hits for a key. */
  reset(key: string): void {
    this.hits.delete(key);
  }
}

/** Extract client IP, honoring Fly/X-Forwarded-For only when behind a trusted proxy. */
export function clientIp(
  headers: Record<string, string | string[] | undefined>,
  remoteAddress: string | undefined,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const fly = headers['fly-client-ip'];
    if (typeof fly === 'string' && fly.trim()) return fly.trim();
    const xffRaw = headers['x-forwarded-for'];
    const xffLast = Array.isArray(xffRaw) ? xffRaw.at(-1) : xffRaw;
    const rightmost = typeof xffLast === 'string' ? xffLast.split(',').at(-1)?.trim() : undefined;
    if (rightmost) return rightmost;
  }
  return remoteAddress || 'unknown';
}

export const CSP_HEADER =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

/** Apply baseline HTTP security headers on every Express response. */
export function applySecurityHeaders(res: { setHeader(name: string, value: string): unknown }): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
}
