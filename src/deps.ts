import type { Clock } from './platform/clock.ts';
import type { AppConfig } from './platform/config.ts';
import type { Random } from './platform/random.ts';

/** Everything `buildApp` needs. Later tasks widen this with repositories and the unit of work. */
export interface AppDeps {
  clock: Clock;
  random: Random;
  config: AppConfig;
}
