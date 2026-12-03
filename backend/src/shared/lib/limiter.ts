/**
 * Small in-memory limiter for per-user quotas (the route-level plugin is
 * per-IP). Single process only; move to Redis when the API is scaled out.
 */
export type Limiter = (key: string) => boolean;

export function createLimiter(options: {
  limit: number;
  windowMs: number;
  minIntervalMs?: number;
}): Limiter {
  const buckets = new Map<string, number[]>();
  const minInterval = options.minIntervalMs ?? 0;

  return (key: string): boolean => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const hits = (buckets.get(key) ?? []).filter((time) => time > cutoff);

    if (hits.length >= options.limit) {
      buckets.set(key, hits);
      return false;
    }

    // Burst guard: at most one hit per interval (used for 1 message / second).
    const last = hits[hits.length - 1];
    if (minInterval > 0 && last !== undefined && now - last < minInterval) {
      buckets.set(key, hits);
      return false;
    }

    hits.push(now);
    buckets.set(key, hits);

    // Keep the map from growing forever on a long-lived process.
    if (buckets.size > 10_000) {
      for (const [bucketKey, times] of buckets) {
        if (times.every((time) => time <= cutoff)) buckets.delete(bucketKey);
      }
    }

    return true;
  };
}
