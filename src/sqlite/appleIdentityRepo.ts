import type { AppleIdentity, AppleIdentityInsertResult } from '../domain/types.ts';
import type { AppleIdentityRepo } from '../repositories/appleIdentityRepo.ts';
import type { Db } from './database.ts';
import { storage } from './storage.ts';

const COLUMNS = 'account_id AS accountId, sub_hash AS subHash, linked_at AS linkedAtMs';

export class SqliteAppleIdentityRepo implements AppleIdentityRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  findBySubHash(subHash: string): Promise<AppleIdentity | null> {
    return storage('appleIdentities.findBySubHash', () => {
      const row = this.db.prepare(`SELECT ${COLUMNS} FROM apple_identities WHERE sub_hash = ?`).get(subHash);
      return (row as AppleIdentity | undefined) ?? null;
    });
  }

  findByAccount(accountId: string): Promise<AppleIdentity | null> {
    return storage('appleIdentities.findByAccount', () => {
      const row = this.db.prepare(`SELECT ${COLUMNS} FROM apple_identities WHERE account_id = ?`).get(accountId);
      return (row as AppleIdentity | undefined) ?? null;
    });
  }

  insert(identity: AppleIdentity): Promise<AppleIdentityInsertResult> {
    return storage('appleIdentities.insert', (): AppleIdentityInsertResult => {
      try {
        this.db
          .prepare('INSERT INTO apple_identities (account_id, sub_hash, linked_at) VALUES (?, ?, ?)')
          .run(identity.accountId, identity.subHash, identity.linkedAtMs);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'SQLITE_CONSTRAINT_UNIQUE') return { ok: false };
        throw err;
      }
      return { ok: true };
    });
  }
}
