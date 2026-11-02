import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/sqlite/database.ts';
import { MIGRATIONS_DIR, migrate } from '../../src/sqlite/migrate.ts';
import { makeRepositories, SqliteUnitOfWork } from '../../src/sqlite/unitOfWork.ts';
import { repositoryContract, type RepoHarness } from './contract.ts';

const NOW = 1_793_600_000_000;
const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lv-sqlite-'));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function harness(db: Db): RepoHarness {
  const repos = makeRepositories(db);
  return {
    repos,
    uow: new SqliteUnitOfWork(db, repos),
    // Every column of every table, from sqlite_master and PRAGMA table_info.
    tablesHolding(value) {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'")
        .pluck()
        .all() as string[];
      return tables.filter((table) => {
        const columns = (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
        const where = columns.map((c) => `CAST("${c}" AS TEXT) = ?`).join(' OR ');
        const hit = db.prepare(`SELECT 1 FROM "${table}" WHERE ${where} LIMIT 1`).get(...columns.map(() => value));
        return hit !== undefined;
      });
    },
  };
}

function freshMemory(): RepoHarness {
  const db = openDatabase(':memory:');
  migrate(db, NOW);
  return harness(db);
}

repositoryContract('sqlite', freshMemory);

describe('sqlite store', () => {
  it('migrations: running twice changes nothing', () => {
    const db = openDatabase(':memory:');
    const first = migrate(db, NOW);
    expect(first).toEqual(['0001_init.sql', '0002_profile_apple.sql']);
    const before = db.prepare('SELECT name, applied_at FROM schema_migrations').all();
    expect(migrate(db, NOW + 5_000)).toEqual([]);
    expect(db.prepare('SELECT name, applied_at FROM schema_migrations').all()).toEqual(before);
  });

  it('migration 0002 on a database made by 0001 only: backfill numbers by (created_at, id), counter, next number, rerun', async () => {
    const only0001 = join(tempDir(), 'm');
    mkdirSync(only0001);
    copyFileSync(join(MIGRATIONS_DIR, '0001_init.sql'), join(only0001, '0001_init.sql'));
    const db = openDatabase(':memory:');
    expect(migrate(db, NOW, only0001)).toEqual(['0001_init.sql']);
    const add = db.prepare('INSERT INTO accounts (id, created_at) VALUES (?, ?)');
    add.run('id-c', NOW + 5); // newest
    add.run('id-b', NOW); // same created_at as id-a: id decides
    add.run('id-a', NOW);

    expect(migrate(db, NOW + 9)).toEqual(['0002_profile_apple.sql']);
    const numbers = db.prepare('SELECT account_id, player_number FROM profiles ORDER BY player_number').all();
    expect(numbers).toEqual([
      { account_id: 'id-a', player_number: 1 },
      { account_id: 'id-b', player_number: 2 },
      { account_id: 'id-c', player_number: 3 },
    ]);
    expect(db.prepare("SELECT value FROM counters WHERE name = 'player_number'").pluck().get()).toBe(3);

    const h = harness(db);
    add.run('id-d', NOW + 10);
    expect((await h.repos.profiles.insertNew('id-d', NOW + 10)).playerNumber).toBe(4);

    const before = db.prepare('SELECT * FROM profiles ORDER BY player_number').all();
    expect(migrate(db, NOW + 20)).toEqual([]);
    expect(db.prepare('SELECT * FROM profiles ORDER BY player_number').all()).toEqual(before);
  });

  it('portable SQL: no SQLite-only features; column types are TEXT, BIGINT, INTEGER; PRAGMA only in the opener', () => {
    const forbidden = /AUTOINCREMENT|WITHOUT ROWID|INSERT OR REPLACE|rowid|json_/i;
    const sqlDir = join(MIGRATIONS_DIR, '..');
    const files = [
      ...readdirSync(MIGRATIONS_DIR).map((f) => join(MIGRATIONS_DIR, f)),
      ...readdirSync(sqlDir)
        .filter((f) => f.endsWith('.ts'))
        .map((f) => join(sqlDir, f)),
    ];
    for (const file of files) {
      expect({ file, hit: forbidden.exec(readFileSync(file, 'utf8'))?.[0] }).toEqual({ file, hit: undefined });
    }
    for (const f of readdirSync(MIGRATIONS_DIR)) {
      expect(readFileSync(join(MIGRATIONS_DIR, f), 'utf8')).not.toMatch(/PRAGMA/i);
    }
    const db = openDatabase(':memory:');
    migrate(db, NOW);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
    for (const table of tables) {
      for (const col of db.pragma(`table_info(${table})`) as { type: string }[]) {
        expect(['TEXT', 'BIGINT', 'INTEGER']).toContain(col.type);
      }
    }
  });

  it('opener: secure_delete is ON and the journal is the default rollback journal', () => {
    const db = openDatabase(join(tempDir(), 'a.db'));
    expect(db.pragma('secure_delete', { simple: true })).toBe(1);
    expect(db.pragma('journal_mode', { simple: true })).toBe('delete');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
  });

  it('byte-level erasure: a deleted account leaves its marker in no file next to the database', async () => {
    const dir = tempDir();
    const path = join(dir, 'lv.db');
    const db = openDatabase(path);
    migrate(db, NOW);
    const h = harness(db);
    const marker = `MARKER-${randomUUID()}-${'x'.repeat(2000)}`;
    const accountId = randomUUID();
    await h.repos.accounts.insert({ id: accountId, createdAtMs: NOW });
    await h.repos.saves.insertFirst(accountId, { blob: marker, clientSaveVersion: 1, lastWriteId: randomUUID(), nowMs: NOW });

    // Positive control: the marker is in the file before the delete.
    db.close();
    const reopened = openDatabase(path);
    expect(readFileSync(path).includes(marker)).toBe(true);
    const h2 = harness(reopened);
    await h2.uow.run((r) => r.accounts.deleteAccount(accountId));
    reopened.close();

    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect({ f, found: readFileSync(join(dir, f)).includes(marker) }).toEqual({ f, found: false });
    expect(existsSync(`${path}-wal`)).toBe(false);
  });
});
