import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AppDeps } from './deps.ts';
import { AppleKeys, type FetchFn } from './platform/appleKeys.ts';
import { SystemClock, type Clock } from './platform/clock.ts';
import type { AppConfig } from './platform/config.ts';
import { CryptoRandom, type Random } from './platform/random.ts';
import { openDatabase } from './sqlite/database.ts';
import { migrate } from './sqlite/migrate.ts';
import { makeRepositories, SqliteUnitOfWork } from './sqlite/unitOfWork.ts';

export interface Composed {
  deps: AppDeps;
  /** Closes the database. Call it on shutdown (or from the app's `onClose`). */
  close(): void;
}

/**
 * The only file in `src/` that imports `src/sqlite/`: opens the database, runs migrations and builds
 * the repositories and unit of work. Tests call it too, with a `:memory:` or temp-file path in
 * `config` and their own `Clock` / `Random`.
 */
export function composeDeps(config: AppConfig, overrides: { clock?: Clock; random?: Random; fetch?: FetchFn } = {}): Composed {
  const clock = overrides.clock ?? new SystemClock();
  if (config.databasePath !== ':memory:') mkdirSync(dirname(config.databasePath), { recursive: true });
  const db = openDatabase(config.databasePath);
  migrate(db, clock.nowMs());
  const repos = makeRepositories(db);
  const uow = new SqliteUnitOfWork(db, repos);
  const fetchFn: FetchFn = overrides.fetch ?? ((url, init) => globalThis.fetch(url, init));
  return {
    deps: { clock, random: overrides.random ?? new CryptoRandom(), config, repos, uow, appleKeys: new AppleKeys(fetchFn, clock) },
    close: () => {
      db.close();
    },
  };
}
