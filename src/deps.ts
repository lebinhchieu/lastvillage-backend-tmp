import type { Clock } from './platform/clock.ts';
import type { AppConfig } from './platform/config.ts';
import type { AppleKeySource } from './platform/appleToken.ts';
import type { Random } from './platform/random.ts';
import type { Repositories, UnitOfWork } from './repositories/unitOfWork.ts';

/** Everything `buildApp` needs. Repositories and the unit of work are interfaces; `compositionRoot.ts` picks the SQLite ones. */
export interface AppDeps {
  clock: Clock;
  random: Random;
  config: AppConfig;
  repos: Repositories;
  uow: UnitOfWork;
  /** Apple's signing keys (cached). Built from `fetch` in `compositionRoot.ts`. */
  appleKeys: AppleKeySource;
}
