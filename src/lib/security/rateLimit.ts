/**
 * Lightweight in-memory sliding-window rate limiter for Next.js API Route Handlers.
 * Survives HMR via globalThis and cleans up stale buckets automatically.
 */

export interface RateLimitConfig {
  /** Unique namespace per route/action (e.g. 'scanner-login', 'booking-create') */
  bucket: string;
  /** Caller identifier key (IP, scannerId, email, etc.) */
  key: string;
  /** Maximum permitted requests inside the window */
  maxRequests: number;
  /** Window duration in milliseconds */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  timestamps: number[];
  expiresAt: number;
}

const globalRateLimit = globalThis as typeof globalThis & {
  __jmmRateLimitStore?: Map<string, BucketEntry>;
  __jmmRateLimitLastSweep?: number;
};

function getStore(): Map<string, BucketEntry> {
  if (!globalRateLimit.__jmmRateLimitStore) {
    globalRateLimit.__jmmRateLimitStore = new Map();
    globalRateLimit.__jmmRateLimitLastSweep = Date.now();
  }
  return globalRateLimit.__jmmRateLimitStore;
}

function sweepExpired(store: Map<string, BucketEntry>, now: number) {
  const lastSweep = globalRateLimit.__jmmRateLimitLastSweep ?? 0;
  if (now - lastSweep < 60_000 && store.size < 2000) {
    return;
  }
  globalRateLimit.__jmmRateLimitLastSweep = now;
  for (const [k, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(k);
    }
  }
}

/**
 * Extracts best-effort client IP from reverse proxy headers (ngrok / Vercel / Nginx).
 */
export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const firstHop = forwarded.split(',')[0]?.trim();
    if (firstHop) return firstHop.slice(0, 64);
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);

  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  return 'unknown-ip';
}

export function checkRateLimit(config: RateLimitConfig): RateLimitResult {
  const now = Date.now();
  const store = getStore();
  sweepExpired(store, now);

  const fullKey = `${config.bucket}:${config.key.toLowerCase()}`;
  const cutoff = now - config.windowMs;
  const existing = store.get(fullKey);
  const recent = existing
    ? existing.timestamps.filter((ts) => ts > cutoff)
    : [];

  if (recent.length >= config.maxRequests) {
    const oldest = recent[0] ?? now;
    const resetAt = oldest + config.windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    store.set(fullKey, {
      timestamps: recent,
      expiresAt: resetAt,
    });
    return {
      allowed: false,
      limit: config.maxRequests,
      remaining: 0,
      resetAt,
      retryAfterSeconds,
    };
  }

  recent.push(now);
  const resetAt = (recent[0] ?? now) + config.windowMs;
  store.set(fullKey, {
    timestamps: recent,
    expiresAt: now + config.windowMs,
  });

  return {
    allowed: true,
    limit: config.maxRequests,
    remaining: Math.max(0, config.maxRequests - recent.length),
    resetAt,
    retryAfterSeconds: 0,
  };
}

export function buildRateLimitHeaders(result: RateLimitResult): HeadersInit {
  return {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(result.resetAt / 1000)),
    ...(result.allowed ? {} : { 'Retry-After': String(result.retryAfterSeconds) }),
  };
}

export function resetRateLimitBucket(bucket: string, key: string): void {
  const store = getStore();
  store.delete(`${bucket}:${key.toLowerCase()}`);
}
