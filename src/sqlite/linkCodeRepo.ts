import type { LinkCode } from '../domain/types.ts';
import type { LinkCodeRepo } from '../repositories/linkCodeRepo.ts';
import type { Db } from './database.ts';
import { storage } from './storage.ts';

export class SqliteLinkCodeRepo implements LinkCodeRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  endUnused(accountId: string, nowMs: number): Promise<number> {
    return storage(
      'linkCodes.endUnused',
      () => this.db.prepare('UPDATE link_codes SET used_at = ? WHERE account_id = ? AND used_at IS NULL').run(nowMs, accountId).changes,
    );
  }

  insert(code: LinkCode): Promise<void> {
    return storage('linkCodes.insert', () => {
      this.db
        .prepare('INSERT INTO link_codes (code_hash, account_id, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?)')
        .run(code.codeHash, code.accountId, code.createdAtMs, code.expiresAtMs, code.usedAtMs);
    });
  }

  spend(codeHash: string, nowMs: number): Promise<{ accountId: string } | null> {
    return storage('linkCodes.spend', () => {
      const res = this.db
        .prepare('UPDATE link_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?')
        .run(nowMs, codeHash, nowMs);
      if (res.changes !== 1) return null;
      const accountId = this.db.prepare('SELECT account_id FROM link_codes WHERE code_hash = ?').pluck().get(codeHash);
      return { accountId: String(accountId) };
    });
  }
}
