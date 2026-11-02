import type { Account } from '../domain/types.ts';
import type { AccountRepo } from '../repositories/accountRepo.ts';
import type { Db } from './database.ts';
import { storage } from './storage.ts';

/** Tables that hold account data, children first. A new table with an account id MUST be added here. */
const ACCOUNT_TABLES_CHILDREN_FIRST = ['apple_identities', 'profiles', 'saves', 'link_codes', 'device_credentials'] as const;

export class SqliteAccountRepo implements AccountRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  insert(account: Account): Promise<void> {
    return storage('accounts.insert', () => {
      this.db.prepare('INSERT INTO accounts (id, created_at) VALUES (?, ?)').run(account.id, account.createdAtMs);
    });
  }

  get(id: string): Promise<Account | null> {
    return storage('accounts.get', () => {
      const row = this.db.prepare('SELECT id, created_at AS createdAtMs FROM accounts WHERE id = ?').get(id);
      return (row as Account | undefined) ?? null;
    });
  }

  deleteAccount(id: string): Promise<void> {
    return storage('accounts.delete', () => {
      for (const table of ACCOUNT_TABLES_CHILDREN_FIRST) {
        this.db.prepare(`DELETE FROM ${table} WHERE account_id = ?`).run(id);
      }
      this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
    });
  }
}
