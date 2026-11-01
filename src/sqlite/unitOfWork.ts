import type { Repositories, UnitOfWork } from '../repositories/unitOfWork.ts';
import { SqliteAccountRepo } from './accountRepo.ts';
import { SqliteCredentialRepo } from './credentialRepo.ts';
import type { Db } from './database.ts';
import { SqliteLinkCodeRepo } from './linkCodeRepo.ts';
import { SqliteSaveRepo } from './saveRepo.ts';

export function makeRepositories(db: Db): Repositories {
  return {
    accounts: new SqliteAccountRepo(db),
    credentials: new SqliteCredentialRepo(db),
    linkCodes: new SqliteLinkCodeRepo(db),
    saves: new SqliteSaveRepo(db),
  };
}

/**
 * One connection, so `run` calls are queued: a second `run` waits for the first to end.
 * Inside `fn`, only await repository calls (the driver is synchronous).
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
      this.db.exec('BEGIN');
      try {
        const value = await fn(this.repos);
        this.db.exec('COMMIT');
        return value;
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    });
    this.tail = result.catch(() => undefined);
    return result;
  }
}
