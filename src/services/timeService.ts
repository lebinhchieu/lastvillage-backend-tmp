import type { Clock } from '../platform/clock.ts';

export class TimeService {
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  serverTimeMs(): number {
    return this.clock.nowMs();
  }
}
