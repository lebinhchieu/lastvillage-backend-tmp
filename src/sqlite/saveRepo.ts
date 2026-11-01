import type { SaveRow, SaveWrite, SaveWriteResult } from '../domain/types.ts';
import type { SaveRepo } from '../repositories/saveRepo.ts';
import type { Db } from './database.ts';
import { storage } from './storage.ts';

const COLUMNS =
  'account_id AS accountId, revision, blob, client_save_version AS clientSaveVersion, size_bytes AS sizeBytes, last_write_id AS lastWriteId, updated_at AS updatedAtMs';

export class SqliteSaveRepo implements SaveRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  private read(accountId: string): SaveRow | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM saves WHERE account_id = ?`).get(accountId);
    return (row as SaveRow | undefined) ?? null;
  }

  get(accountId: string): Promise<SaveRow | null> {
    return storage('saves.get', () => this.read(accountId));
  }

  insertFirst(accountId: string, w: SaveWrite): Promise<SaveWriteResult> {
    return storage('saves.insertFirst', (): SaveWriteResult => {
      try {
        this.db
          .prepare(
            'INSERT INTO saves (account_id, revision, blob, client_save_version, size_bytes, last_write_id, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?)',
          )
          .run(accountId, w.blob, w.clientSaveVersion, Buffer.byteLength(w.blob, 'utf8'), w.lastWriteId, w.nowMs);
      } catch (err) {
        if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
          return { ok: false, current: this.read(accountId) };
        }
        throw err;
      }
      return { ok: true, revision: 1, updatedAtMs: w.nowMs };
    });
  }

  compareAndSwap(accountId: string, baseRevision: number, w: SaveWrite): Promise<SaveWriteResult> {
    return storage('saves.cas', (): SaveWriteResult => {
      const res = this.db
        .prepare(
          'UPDATE saves SET blob = ?, revision = revision + 1, client_save_version = ?, size_bytes = ?, last_write_id = ?, updated_at = ? WHERE account_id = ? AND revision = ?',
        )
        .run(w.blob, w.clientSaveVersion, Buffer.byteLength(w.blob, 'utf8'), w.lastWriteId, w.nowMs, accountId, baseRevision);
      if (res.changes === 1) return { ok: true, revision: baseRevision + 1, updatedAtMs: w.nowMs };
      return { ok: false, current: this.read(accountId) };
    });
  }
}
