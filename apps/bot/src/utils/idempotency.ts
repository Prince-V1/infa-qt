import { ConflictError } from '@infa-qt/shared';

export class IdempotencyGuard {
  private readonly inFlight = new Map<string, number>();

  constructor(private readonly ttlMs = 15_000) {}

  public acquire(key: string, now = Date.now()): () => void {
    this.prune(now);
    if (this.inFlight.has(key)) {
      throw new ConflictError('A duplicate request is already being processed. Please wait.');
    }
    this.inFlight.set(key, now + this.ttlMs);
    return () => {
      this.inFlight.delete(key);
    };
  }

  private prune(now: number): void {
    for (const [key, expiresAt] of this.inFlight.entries()) {
      if (expiresAt <= now) {
        this.inFlight.delete(key);
      }
    }
  }
}
