import type { DeviceCredential } from '../domain/types.ts';
import type { CredentialRepo } from '../repositories/credentialRepo.ts';
import type { Db } from './database.ts';
import { storage } from './storage.ts';

const COLUMNS =
  'id, account_id AS accountId, token_hash AS tokenHash, created_at AS createdAtMs, last_seen_at AS lastSeenAtMs';

export class SqliteCredentialRepo implements CredentialRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  insert(c: DeviceCredential): Promise<void> {
    return storage('credentials.insert', () => {
      this.db
        .prepare('INSERT INTO device_credentials (id, account_id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
        .run(c.id, c.accountId, c.tokenHash, c.createdAtMs, c.lastSeenAtMs);
    });
  }

  findByTokenHash(tokenHash: string): Promise<DeviceCredential | null> {
    return storage('credentials.find', () => {
      const row = this.db.prepare(`SELECT ${COLUMNS} FROM device_credentials WHERE token_hash = ?`).get(tokenHash);
      return (row as DeviceCredential | undefined) ?? null;
    });
  }

  touch(id: string, nowMs: number): Promise<void> {
    return storage('credentials.touch', () => {
      this.db.prepare('UPDATE device_credentials SET last_seen_at = ? WHERE id = ?').run(nowMs, id);
    });
  }

  countForAccount(accountId: string): Promise<number> {
    return storage('credentials.count', () => {
      const n = this.db.prepare('SELECT COUNT(*) FROM device_credentials WHERE account_id = ?').pluck().get(accountId);
      return Number(n);
    });
  }
}
