import type { Clock } from './clock.ts';
import type { LimitRule } from './config.ts';

/**
 * Counts failed tries per key (the client IP) in sliding windows. Only failures are recorded, so
 * successful redeems never fill it. A key's timestamps are pruned on every access, an empty key is
 * deleted, and a periodic sweep drops idle keys, so the map cannot grow without bound.
 */
export class FailureCounter {
  private readonly clock: Clock;
  private readonly rules: LimitRule[];
  private readonly longestMs: number;
  private readonly hits = new Map<string, number[]>();
  private lastSweepMs = 0;

  constructor(clock: Clock, rules: LimitRule[]) {
    this.clock = clock;
    this.rules = rules;
    this.longestMs = Math.max(...rules.map((r) => r.windowMs));
  }

  private prune(key: string, now: number): number[] {
    const kept = (this.hits.get(key) ?? []).filter((t) => now - t < this.longestMs);
    if (kept.length === 0) this.hits.delete(key);
    else this.hits.set(key, kept);
    return kept;
  }

  /** Drops every idle key. Runs at most once per longest window. */
  private sweep(now: number): void {
    if (now - this.lastSweepMs < this.longestMs) return;
    this.lastSweepMs = now;
    for (const key of [...this.hits.keys()]) this.prune(key, now);
  }

  /** Seconds to wait when any rule is full for this key, else null. */
  blockedForSec(key: string): number | null {
    const now = this.clock.nowMs();
    this.sweep(now);
    const times = this.prune(key, now);
    let waitMs = 0;
    for (const rule of this.rules) {
      const inWindow = times.filter((t) => now - t < rule.windowMs);
      if (inWindow.length >= rule.max) {
        // The rule frees up when the failure at this index leaves the window.
        const freeing = inWindow[inWindow.length - rule.max]!;
        waitMs = Math.max(waitMs, freeing + rule.windowMs - now);
      }
    }
    return waitMs > 0 ? Math.max(1, Math.ceil(waitMs / 1000)) : null;
  }

  record(key: string): void {
    const times = this.prune(key, this.clock.nowMs());
    times.push(this.clock.nowMs());
    this.hits.set(key, times);
  }

  /** Number of tracked keys (for the prune test). */
  size(): number {
    return this.hits.size;
  }
}
