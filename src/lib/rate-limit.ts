// ====== Best-effort in-memory rate limiter for API routes ======
//
// The dashboard is a free, public, unauthenticated product, so mutating
// endpoints (watchlist writes, scan dispatch) need a basic abuse guard.
// On Cloudflare Workers each isolate has its own memory, so this is
// per-isolate best effort — it still blocks burst abuse from a single
// client within one isolate, which covers the realistic threat model
// (curious users / scripts hammering the button), without any paid add-on.
//
// Honest limitation: it is NOT a distributed WAF rule. Documented in the
// security report; Cloudflare's free DDoS layer sits in front anyway.

interface Bucket {
  timestamps: number[];
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_BUCKETS = 5000; // hard cap so memory cannot grow unbounded

/**
 * Extract a client identifier from the request. Cloudflare injects the
 * real client IP in CF-Connecting-IP; X-Forwarded-For is the fallback.
 */
export function clientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf;
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim();
  return "unknown";
}

function sweep(now: number): void {
  if (now - lastSweep < SWEEP_INTERVAL_MS) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    // Drop buckets whose newest hit is older than 10 minutes.
    const newest = bucket.timestamps[bucket.timestamps.length - 1] ?? 0;
    if (now - newest > 10 * 60 * 1000) buckets.delete(key);
  }
}

/**
 * Sliding-window limiter. Returns true when the request is ALLOWED,
 * false when the client exceeded `limit` hits inside `windowMs`.
 */
export function rateLimit(
  request: Request,
  scope: string,
  limit: number,
  windowMs: number,
): boolean {
  const now = Date.now();
  sweep(now);

  const key = `${scope}:${clientIp(request)}`;
  if (buckets.size >= MAX_BUCKETS) {
    // Under memory pressure, fail OPEN for reads is dangerous; fail OPEN
    // here means abuse protection silently stops — acceptable for a guard
    // that is defense-in-depth, and it never breaks real users.
    return true;
  }

  const bucket = buckets.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
  if (bucket.timestamps.length >= limit) {
    buckets.set(key, bucket);
    return false;
  }
  bucket.timestamps.push(now);
  buckets.set(key, bucket);
  return true;
}
