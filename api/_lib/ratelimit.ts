import { tooManyRequests } from './errors';

// Best-effort in-memory rate limiting for auth endpoints. Each serverless
// instance has its own map, which is enough to slow down a single attacker
// without adding infrastructure.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

function sweep(now: number): void {
  if (buckets.size < 5000) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/** Throws 429 when the key has exceeded MAX_ATTEMPTS inside the window. */
export function rateLimit(key: string): void {
  const now = Date.now();
  sweep(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  bucket.count += 1;
  if (bucket.count > MAX_ATTEMPTS) throw tooManyRequests();
}

/** Clear a key after a successful action (e.g. a good password). */
export function rateLimitReset(key: string): void {
  buckets.delete(key);
}
