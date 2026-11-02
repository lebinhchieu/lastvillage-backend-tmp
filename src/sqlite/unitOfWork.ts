import { StorageError } from '../domain/errors.ts';
import type { Repositories, UnitOfWork } from '../repositories/unitOfWork.ts';
import { SqliteAccountRepo } from './accountRepo.ts';
import { SqliteAppleIdentityRepo } from './appleIdentityRepo.ts';
import { SqliteCredentialRepo } from './credentialRepo.ts';
import type { Db } from './database.ts';
import { SqliteLinkCodeRepo } from './linkCodeRepo.ts';
import { SqliteProfileRepo } from './profileRepo.ts';
import { SqliteSaveRepo } from './saveRepo.ts';

export function makeRepositories(db: Db): Repositories {
  return {
    accounts: new SqliteAccountRepo(db),
    appleIdentities: new SqliteAppleIdentityRepo(db),
    credentials: new SqliteCredentialRepo(db),
    linkCodes: new SqliteLinkCodeRepo(db),
    profiles: new SqliteProfileRepo(db),
    saves: new SqliteSaveRepo(db),
  };
}

/**
 * One connection, so `run` calls are queued: a second `run` waits for the first to end.
 * Inside `fn`, only await repository calls (the driver is synchronous).
 * A `run` inside a `run` never finishes (it queues behind the outer one): services call `uow.run`
 * once and use only the `repos` it gives.
 */
export class SqliteUnitOfWork implements UnitOfWork {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly db: Db;
  private readonly repos: Repositories;

  constructor(db: Db, repos: Repositories) {
    this.db = db;
    this.repos = repos;
  }

  run<T>(fn: (repos: Repositories) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      this.exec('BEGIN');
      let value: T;
      try {
        value = await fn(this.repos);
      } catch (err) {
        this.exec('ROLLBACK');
        throw err; // an error from `fn` passes through unchanged
      }
      this.exec('COMMIT');
      return value;
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** A failing BEGIN, COMMIT or ROLLBACK is a storage failure (503), not an unknown error (500). */
  private exec(sql: 'BEGIN' | 'COMMIT' | 'ROLLBACK'): void {
    try {
      this.db.exec(sql);
    } catch (cause) {
      throw new StorageError(`storage failed: ${sql}`, { cause });
    }
  }
}
