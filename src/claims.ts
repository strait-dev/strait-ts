/**
 * A memory of the (run, claim) pairs of the calls that were accepted, so that a signed call that comes a second time is
 * refused.
 *
 * @module
 */

/** How long a pair is kept: 10 minutes, the time that the protocols ask for. */
export const CLAIM_MEMORY_MS = 600_000;

/**
 * The pairs that were accepted. It holds at most `size` of them, each for `ttl` milliseconds. A clock that goes back
 * keeps them longer.
 */
export class Claims {
  private readonly at = new Map<string, number>();
  private readonly size: number;
  private readonly ttl: number;

  constructor(size: number, ttl: number) {
    this.size = size;
    this.ttl = ttl;
  }

  seen(key: string, now: number): boolean {
    this.forget(now);
    return this.at.has(key);
  }

  remember(key: string, now: number): void {
    this.forget(now);
    if (this.at.size >= this.size) {
      const oldest = this.at.keys().next();
      if (oldest.done !== true) {
        this.at.delete(oldest.value);
      }
    }
    this.at.set(key, now);
  }

  private forget(now: number): void {
    for (const [key, at] of this.at) {
      if (now - at < this.ttl) {
        return;
      }
      this.at.delete(key);
    }
  }
}
