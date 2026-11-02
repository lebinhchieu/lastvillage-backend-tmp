import type { Profile } from '../domain/types.ts';
import type { ProfileRepo } from '../repositories/profileRepo.ts';
import type { Db } from './database.ts';
import { storage } from './storage.ts';

const COLUMNS =
  'account_id AS accountId, player_number AS playerNumber, display_name AS displayName, updated_at AS updatedAtMs';

export class SqliteProfileRepo implements ProfileRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  private read(accountId: string): Profile | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM profiles WHERE account_id = ?`).get(accountId);
    return (row as Profile | undefined) ?? null;
  }

  insertNew(accountId: string, nowMs: number): Promise<Profile> {
    return storage('profiles.insertNew', () => {
      const playerNumber = this.db
        .prepare("UPDATE counters SET value = value + 1 WHERE name = 'player_number' RETURNING value")
        .pluck()
        .get() as number;
      this.db
        .prepare("INSERT INTO profiles (account_id, player_number, display_name, updated_at) VALUES (?, ?, '', ?)")
        .run(accountId, playerNumber, nowMs);
      return { accountId, playerNumber, displayName: '', updatedAtMs: nowMs };
    });
  }

  get(accountId: string): Promise<Profile | null> {
    return storage('profiles.get', () => this.read(accountId));
  }

  setName(accountId: string, displayName: string, nowMs: number): Promise<Profile | null> {
    return storage('profiles.setName', () => {
      const res = this.db
        .prepare('UPDATE profiles SET display_name = ?, updated_at = ? WHERE account_id = ?')
        .run(displayName, nowMs, accountId);
      return res.changes === 1 ? this.read(accountId) : null;
    });
  }
}
