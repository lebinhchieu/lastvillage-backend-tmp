import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { StorageError } from '../src/domain/errors.ts';
import { CryptoRandom } from '../src/platform/random.ts';
import type { UnitOfWork } from '../src/repositories/unitOfWork.ts';
import { hashToken, TOUCH_INTERVAL_MS } from '../src/services/authService.ts';
import { openDatabase, type Db } from '../src/sqlite/database.ts';
import { SqliteUnitOfWork, makeRepositories } from '../src/sqlite/unitOfWork.ts';
import { CLIENT_HEADERS, makeApp, type TestApp } from './helpers.ts';

const dirs: string[] = [];
const dbs: Db[] = [];
let current: TestApp | undefined;

afterEach(async () => {
  await current?.app.close();
  current = undefined;
  for (const db of dbs.splice(0)) db.close();
});
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Temp-file database, so the test can read the tables through a second connection. */
async function start(env: Record<string, string> = {}, tweak?: (deps: TestApp['deps']) => void): Promise<{ t: TestApp; db: Db }> {
  const dir = mkdtempSync(join(tmpdir(), 'lv-auth-'));
  dirs.push(dir);
  const path = join(dir, 'test.db');
  const t = await makeApp({ DATABASE_PATH: path, ...env }, { random: new CryptoRandom(), ...(tweak ? { tweak } : {}) });
  current = t;
  const db = openDatabase(path);
  dbs.push(db);
  return { t, db };
}

const bearer = (token: string) => ({ ...CLIENT_HEADERS, authorization: `Bearer ${token}` });

async function newGuest(t: TestApp) {
  const res = await t.app.inject({ method: 'POST', url: '/v1/guests', headers: CLIENT_HEADERS, payload: {} });
  return { res, body: res.json() as { accountId: string; token: string; revision: number; serverTimeMs: number } };
}

describe('POST /v1/guests (R3)', () => {
  it('returns 201 with a new account and token each call; the database holds only the token hash', async () => {
    const { t, db } = await start();
    const a = await newGuest(t);
    const b = await newGuest(t);

    expect(a.res.statusCode).toBe(201);
    expect(a.body).toMatchObject({ revision: 0, serverTimeMs: t.clock.now });
    expect(a.body.accountId).not.toBe(b.body.accountId);
    expect(a.body.token).not.toBe(b.body.token);

    const hashes = db.prepare('SELECT token_hash FROM device_credentials').pluck().all();
    expect(hashes).toContain(hashToken(a.body.token));
    expect(hashes).not.toContain(a.body.token);
    const hit = db.prepare('SELECT COUNT(*) FROM device_credentials WHERE token_hash = ? OR id = ?').pluck().get(a.body.token, a.body.token);
    expect(hit).toBe(0);
  });

  it('returns 429 with retryAfterSec and Retry-After past the limit', async () => {
    const { t } = await start({ LIMIT_GUESTS_PER_MIN: '2' });
    await newGuest(t);
    await newGuest(t);
    const third = await newGuest(t);
    expect(third.res.statusCode).toBe(429);
    const body = third.res.json() as { code: string; retryAfterSec: number };
    expect(body.code).toBe('rate_limited');
    expect(body.retryAfterSec).toBeGreaterThan(0);
    expect(Number(third.res.headers['retry-after'])).toBe(body.retryAfterSec);
  });
});

describe('auth plugin', () => {
  it('accepts a valid token; missing, wrong and deleted-account tokens all give the same 401', async () => {
    const { t } = await start();
    t.app.get('/v1/_probe', { config: { auth: true } }, async () => ({ ok: true }));
    const g = await newGuest(t);

    const ok = await t.app.inject({ method: 'GET', url: '/v1/_probe', headers: bearer(g.body.token) });
    expect(ok.statusCode).toBe(200);

    const missing = await t.app.inject({ method: 'GET', url: '/v1/_probe', headers: CLIENT_HEADERS });
    const wrong = await t.app.inject({ method: 'GET', url: '/v1/_probe', headers: bearer('not-a-token') });
    await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(g.body.token) });
    const deleted = await t.app.inject({ method: 'GET', url: '/v1/_probe', headers: bearer(g.body.token) });

    for (const res of [missing, wrong, deleted]) {
      expect(res.statusCode).toBe(401);
      const body = res.json() as { code: string; message: string };
      expect(body.code).toBe('unauthorized');
      expect(body.message).toBe((missing.json() as { message: string }).message);
    }
  });

  it('updates last_seen_at at most once per hour', async () => {
    const { t, db } = await start();
    t.app.get('/v1/_probe', { config: { auth: true } }, async () => ({ ok: true }));
    const g = await newGuest(t);
    const created = t.clock.now;
    const seen = () => db.prepare('SELECT last_seen_at FROM device_credentials').pluck().get();
    const hit = () => t.app.inject({ method: 'GET', url: '/v1/_probe', headers: bearer(g.body.token) });

    t.clock.now = created + TOUCH_INTERVAL_MS - 1;
    await hit();
    expect(seen()).toBe(created);

    t.clock.now = created + TOUCH_INTERVAL_MS;
    await hit();
    expect(seen()).toBe(created + TOUCH_INTERVAL_MS);

    t.clock.now = created + TOUCH_INTERVAL_MS + 5;
    await hit();
    expect(seen()).toBe(created + TOUCH_INTERVAL_MS);
  });
});

describe('DELETE /v1/account (R8, BAC-23)', () => {
  it('deletes only the caller account; its other token, a repeat call and nothing of account B are affected', async () => {
    const { t, db } = await start();
    const a = await newGuest(t);
    const b = await newGuest(t);

    // Seed through the repositories: a second token for A, and a link code and a save for each account.
    const now = t.clock.now;
    const token2 = 'second-device-token-for-a';
    await t.deps.repos.credentials.insert({ id: 'cred-a2', accountId: a.body.accountId, tokenHash: hashToken(token2), createdAtMs: now, lastSeenAtMs: now });
    for (const [id, tag] of [[a.body.accountId, 'a'], [b.body.accountId, 'b']] as const) {
      await t.deps.repos.linkCodes.insert({ codeHash: `hash-${tag}`, accountId: id, createdAtMs: now, expiresAtMs: now + 600_000, usedAtMs: null });
      await t.deps.repos.saves.insertFirst(id, { blob: `blob-${tag}`, clientSaveVersion: 1, lastWriteId: `w-${tag}`, nowMs: now });
    }

    const del = await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(a.body.token) });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ deleted: true });

    expect((await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(token2) })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(a.body.token) })).statusCode).toBe(401);

    const count = (table: string, id: string) => db.prepare(`SELECT COUNT(*) FROM ${table} WHERE ${table === 'accounts' ? 'id' : 'account_id'} = ?`).pluck().get(id);
    for (const table of ['accounts', 'device_credentials', 'link_codes', 'saves']) {
      expect(count(table, a.body.accountId), table).toBe(0);
      expect(count(table, b.body.accountId), table).toBe(1);
    }
    // B is untouched: its token still works.
    const bDel = await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(b.body.token) });
    expect(bDel.statusCode).toBe(200);
  });

  it('returns 429 with retryAfterSec past the per-account limit', async () => {
    // The first delete fails in storage (503), so the account survives and the second hits the limit.
    let fail = false;
    const { t } = await start({ LIMIT_ACCOUNT_DELETE_PER_HOUR: '1' }, (deps) => {
      const real: UnitOfWork = deps.uow;
      deps.uow = { run: (fn) => (fail ? Promise.reject(new StorageError('down')) : real.run(fn)) };
    });
    const g = await newGuest(t);
    fail = true;
    const first = await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(g.body.token) });
    expect(first.statusCode).toBe(503);
    const second = await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(g.body.token) });
    expect(second.statusCode).toBe(429);
    const body = second.json() as { code: string; retryAfterSec: number };
    expect(body.code).toBe('rate_limited');
    expect(body.retryAfterSec).toBeGreaterThan(0);
    expect(Number(second.headers['retry-after'])).toBe(body.retryAfterSec);
  });
});

describe('logs', () => {
  it('hold a requestId line per request and no account id, token or token hash', async () => {
    const { t } = await start({ LOG_LEVEL: 'trace' });
    const badToken = 'attempted-bad-token-value';

    const g = await newGuest(t);
    const bad = await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(badToken) });
    const del = await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(g.body.token) });
    expect(bad.statusCode).toBe(401);
    expect(del.statusCode).toBe(200);

    const lines = t.logs();
    expect(lines.length).toBeGreaterThan(0);
    for (const res of [g.res, bad, del]) {
      const id = res.headers['x-request-id'];
      expect(lines.some((l) => l['reqId'] === id), `a log line for request ${String(id)}`).toBe(true);
    }

    const text = t.rawLogs();
    const forbidden = [g.body.accountId, g.body.token, hashToken(g.body.token), badToken, hashToken(badToken)];
    for (const value of forbidden) expect(text.includes(value), `log holds ${value.slice(0, 6)}...`).toBe(false);
  });
});

describe('UnitOfWork storage failures', () => {
  it('a failing COMMIT gives StorageError (503), and an error from fn passes through unchanged', async () => {
    const db = openDatabase(':memory:');
    const failing = { exec: (sql: string) => (sql === 'COMMIT' ? (() => { throw new Error('disk full'); })() : db.exec(sql)) } as unknown as Db;
    const uow = new SqliteUnitOfWork(failing, makeRepositories(db));
    await expect(uow.run(async () => 1)).rejects.toBeInstanceOf(StorageError);

    db.close();

    const db2 = openDatabase(':memory:');
    const own = new Error('mine');
    await expect(new SqliteUnitOfWork(db2, makeRepositories(db2)).run(async () => { throw own; })).rejects.toBe(own);
    db2.close();
  });
});
