import { RateLimitError } from '@infa-qt/shared';

interface BucketEntry {
  timestamps: number[];
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  public consume(key: string, now = Date.now()): void {
    const cutoff = now - this.windowMs;
    const entry = this.buckets.get(key) ?? { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

    if (entry.timestamps.length >= this.maxRequests) {
      const oldest = entry.timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, entry);
      throw new RateLimitError(retryAfterSeconds);
    }

    entry.timestamps.push(now);
    this.buckets.set(key, entry);
  }

  public prune(now = Date.now()): void {
    const cutoff = now - this.windowMs;
    for (const [key, entry] of this.buckets.entries()) {
      entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
      if (entry.timestamps.length === 0) {
        this.buckets.delete(key);
      }
    }
  }
}
