export interface Clock {
  nowMs(): number;
}

/** Wall clock that never goes backwards, even if the system clock is stepped back. */
export class SystemClock implements Clock {
  private last = 0;

  nowMs(): number {
    const now = Date.now();
    if (now > this.last) this.last = now;
    return this.last;
  }
}
