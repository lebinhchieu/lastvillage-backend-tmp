import { Ajv } from 'ajv';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { composeDeps } from '../src/compositionRoot.ts';
import { loadConfig } from '../src/platform/config.ts';
import { hashToken } from '../src/services/authService.ts';
import { BUNDLE_ID, fakeFetch, goodClaims, jsonResponse, jwksFor, makeKeyPair, sha256Hex, signToken } from './appleHelpers.ts';
import { CLIENT_HEADERS } from './helpers.ts';

/**
 * End to end through `fastify.inject` on a real SQLite file and the real clock (this file only).
 * One flow covers BAC-23 and the log rules; a second test covers BAC-12 (restart).
 */

interface Seen {
  method: string;
  template: string;
  status: number;
  body: unknown;
}

const appleKeyPair = makeKeyPair();
const KID = 'KidMarker-q7Zx';
const RAW_NONCE = 'NonceMarker-0123456789';
const APPLE_SUB = 'SubMarker.001234.abcdef';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'lastvil-e2e-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function env(file: string): Record<string, string> {
  return {
    LOG_LEVEL: 'trace',
    DATABASE_PATH: join(dir, file),
    MIN_CLIENT_VERSION: '1.9.0',
    LIMIT_TIME_PER_MIN: '1000',
    LIMIT_REDEEM_FAILED_PER_MIN: '50',
    APPLE_CLIENT_IDS: BUNDLE_ID,
  };
}

async function start(file: string): Promise<{ app: FastifyInstance; log: () => string }> {
  let text = '';
  const logStream = new Writable({
    write(chunk, _enc, done) {
      text += String(chunk);
      done();
    },
  });
  // Real Clock and real CryptoRandom; Apple's key URL is answered by a fake fetch (no test reaches Apple).
  const apple = fakeFetch(() => jsonResponse(jwksFor([{ kid: KID, publicKey: appleKeyPair.publicKey }])));
  const { deps, close } = composeDeps(loadConfig(env(file)), { fetch: apple.fn });
  const app = await buildApp(deps, { logStream });
  app.addHook('onClose', async () => close());
  return { app, log: () => text };
}

const auth = (token: string) => ({ ...CLIENT_HEADERS, authorization: `Bearer ${token}` });

/** Every null anywhere in a JSON value (Unity `JsonUtility` cannot read null). */
function nullPaths(value: unknown, path = '$'): string[] {
  if (value === null) return [path];
  if (Array.isArray(value)) return value.flatMap((v, i) => nullPaths(v, `${path}[${i}]`));
  if (typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => nullPaths(v, `${path}.${k}`));
  return [];
}

describe('flow: two devices, one account, delete (BAC-23, BAC-24, S4)', () => {
  it('runs the whole story; responses match OpenAPI; logs hold no secret', async () => {
    const { app, log } = await start('flow.db');
    app.post('/__throw', { schema: { hide: true } }, async () => {
      throw new Error('boom');
    });
    const seen: Seen[] = [];
    const secrets: string[] = [];

    async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', template: string, headers: Record<string, string>, payload?: unknown, url = template) {
      const res = await app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
      const body = res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {};
      seen.push({ method: method.toLowerCase(), template, status: res.statusCode, body });
      return { status: res.statusCode, body };
    }
    const noteCode = (code: string) => {
      const plain = code.replace('-', '');
      secrets.push(code, plain, plain.toLowerCase(), code.toLowerCase());
    };

    expect((await call('GET', '/health', {})).status).toBe(200);
    const time = await call('GET', '/v1/time', {});
    expect(Math.abs((time.body['serverTimeMs'] as number) - Date.now())).toBeLessThan(5000);

    // A: guest, first save.
    const a = (await call('POST', '/v1/guests', CLIENT_HEADERS, {})).body as { accountId: string; token: string };
    secrets.push(a.accountId, a.token, hashToken(a.token));
    expect((await call('GET', '/v1/save', auth(a.token))).body).toMatchObject({ hasSave: false, revision: 0, blob: '' });
    const put1 = await call('PUT', '/v1/save', auth(a.token), { writeId: 'w1', baseRevision: 0, clientSaveVersion: 1, blob: 'blob-A1' });
    expect(put1).toMatchObject({ status: 200, body: { revision: 1 } });

    // Profile: R11 then R12; neither the name nor the player id may reach the logs.
    const profile = await call('GET', '/v1/profile', auth(a.token));
    expect(profile).toMatchObject({ status: 200, body: { displayName: '', appleLinked: false } });
    const playerId = profile.body['playerId'] as string;
    expect(playerId).toMatch(/^LV-\d{6}$/);
    const displayName = 'ZorblaxNameMarker';
    expect(await call('PUT', '/v1/profile', auth(a.token), { displayName })).toMatchObject({ status: 200, body: { displayName, playerId } });
    secrets.push(displayName, playerId);

    // Apple: two failed R9 (garbage; valid signature, wrong audience), then R10, R9, R11 on account A.
    const appleToken = (extra: Record<string, unknown> = {}) =>
      signToken(appleKeyPair.privateKey, goodClaims(Date.now(), RAW_NONCE, { sub: APPLE_SUB, ...extra }), { kid: KID });
    const applePayload = (identityToken: string) => ({ identityToken, nonce: RAW_NONCE });
    const goodApple = appleToken();
    const wrongAud = appleToken({ aud: 'com.other.app' });
    secrets.push(goodApple, wrongAud, RAW_NONCE, sha256Hex(RAW_NONCE), APPLE_SUB, sha256Hex(APPLE_SUB), KID);
    const garbage = 'GarbageTokenMarker.part2.part3';
    secrets.push(garbage);
    expect((await call('POST', '/v1/auth/apple', CLIENT_HEADERS, applePayload(garbage))).status).toBe(403);
    expect((await call('POST', '/v1/auth/apple', CLIENT_HEADERS, applePayload(wrongAud))).status).toBe(403);
    expect(await call('POST', '/v1/account/apple', auth(a.token), applePayload(goodApple))).toMatchObject({ status: 200, body: { appleLinked: true, playerId } });
    const viaApple = await call('POST', '/v1/auth/apple', CLIENT_HEADERS, applePayload(goodApple));
    expect(viaApple).toMatchObject({ status: 200, body: { created: false, accountId: a.accountId, hasSave: true, revision: 1, displayName, playerId } });
    secrets.push(viaApple.body['token'] as string, hashToken(viaApple.body['token'] as string));
    expect((await call('GET', '/v1/profile', auth(viaApple.body['token'] as string))).body).toMatchObject({ appleLinked: true, displayName });

    // A makes C1; B redeems it and reads the same save.
    const c1 = (await call('POST', '/v1/link-codes', auth(a.token), {})).body['code'] as string;
    noteCode(c1);
    const redeem = await call('POST', '/v1/link-codes/redeem', CLIENT_HEADERS, { code: c1 });
    expect(redeem.status).toBe(200);
    const b = redeem.body as { accountId: string; token: string; hasSave: boolean; revision: number };
    secrets.push(b.token, hashToken(b.token));
    expect(b).toMatchObject({ accountId: a.accountId, hasSave: true, revision: 1 });
    expect(b.token).not.toBe(a.token);
    expect((await call('GET', '/v1/save', auth(b.token))).body).toMatchObject({ hasSave: true, revision: 1, blob: 'blob-A1' });

    // B writes with a stale revision: 409 with the current save. Then B writes with serverRevision.
    const stale = await call('PUT', '/v1/save', auth(b.token), { writeId: 'w2', baseRevision: 0, clientSaveVersion: 1, blob: 'blob-B1' });
    expect(stale).toMatchObject({ status: 409, body: { code: 'revision_conflict', serverRevision: 1, blob: 'blob-A1' } });
    const putB = await call('PUT', '/v1/save', auth(b.token), { writeId: 'w3', baseRevision: stale.body['serverRevision'] as number, clientSaveVersion: 1, blob: 'blob-B1' });
    expect(putB).toMatchObject({ status: 200, body: { revision: 2 } });

    // A is now stale: 409 shows B's blob.
    const aStale = await call('PUT', '/v1/save', auth(a.token), { writeId: 'w4', baseRevision: 1, clientSaveVersion: 1, blob: 'blob-A2' });
    expect(aStale).toMatchObject({ status: 409, body: { serverRevision: 2, blob: 'blob-B1' } });

    // Failure paths that must stay out of the logs.
    expect((await call('GET', '/v1/save', auth('not-a-real-token-123'))).status).toBe(401);
    secrets.push('not-a-real-token-123');
    const wrongCode = 'ZZZZ-ZZZZ';
    noteCode(wrongCode);
    expect((await call('POST', '/v1/link-codes/redeem', CLIENT_HEADERS, { code: wrongCode })).body).toMatchObject({ code: 'link_code_invalid' });
    const thrown = await app.inject({ method: 'POST', url: '/__throw', headers: auth(a.token), payload: { marker: 'BODY-MARKER-77' } });
    expect(thrown.statusCode).toBe(500);

    // A makes C2, nobody redeems it, A deletes the account.
    const c2 = (await call('POST', '/v1/link-codes', auth(a.token), {})).body['code'] as string;
    noteCode(c2);
    expect(await call('DELETE', '/v1/account', auth(a.token))).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await call('POST', '/v1/link-codes/redeem', CLIENT_HEADERS, { code: c2 })).toMatchObject({ status: 404, body: { code: 'link_code_invalid' } });
    expect((await call('GET', '/v1/save', auth(b.token))).status).toBe(401);
    expect((await call('GET', '/v1/save', auth(a.token))).status).toBe(401);

    // Every real response matches the OpenAPI schema; serverTimeMs is required in every 2xx but R1 and R8.
    const paths = (app.swagger() as unknown as { paths: Record<string, Record<string, { responses: Record<string, { content?: { 'application/json': { schema: object } } }> }>> }).paths;
    const ajv = new Ajv({ strict: false });
    const checked = new Set<string>();
    for (const s of seen) {
      const schema = paths[s.template]?.[s.method]?.responses[String(s.status)]?.content?.['application/json'].schema;
      expect(schema, `${s.method} ${s.template} ${s.status} has a schema`).toBeDefined();
      expect(ajv.validate(schema!, s.body), `${s.method} ${s.template} ${s.status}: ${ajv.errorsText()}`).toBe(true);
      checked.add(`${s.method} ${s.template}`);
    }
    for (const [path, ops] of Object.entries(paths)) {
      for (const [method, op] of Object.entries(ops)) {
        expect(checked.has(`${method} ${path}`), `flow called ${method} ${path}`).toBe(true);
        const ok = Object.entries(op.responses).find(([status]) => status.startsWith('2'))?.[1].content?.['application/json'].schema as { required?: string[] };
        const needsTime = path.startsWith('/v1/') && !(method === 'delete' && path === '/v1/account');
        if (needsTime) expect(ok.required, `${method} ${path} 2xx`).toContain('serverTimeMs');
      }
    }
    for (const s of seen) expect(nullPaths(s.body), `${s.method} ${s.template} ${s.status} has no null`).toEqual([]);

    // Logs: not empty, trace level, no secret, and the 500 line has no headers or body.
    await app.close();
    const text = log();
    expect(text.length).toBeGreaterThan(0);
    const lines = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    for (const secret of secrets) expect(text, `log holds a secret of ${secret.length} chars`).not.toContain(secret);
    expect(text).not.toContain('BODY-MARKER-77');
    const errLine = lines.find((l) => l['level'] === 50);
    expect(errLine).toBeDefined();
    // A failed Apple verify logs one line: reqId, level, time, msg and a reason from the closed list.
    const rejects = lines.filter((l) => l['msg'] === 'apple verify failed');
    expect(rejects.map((l) => l['reason'])).toEqual(['malformed', 'wrong_audience']);
    for (const line of rejects) expect(Object.keys(line).sort()).toEqual(['level', 'msg', 'reason', 'reqId', 'time']);
    expect(JSON.stringify(errLine)).not.toMatch(/authorization|headers|BODY-MARKER/i);
  });
});

describe('restart (BAC-12)', () => {
  it('a save is still there, same revision and blob, after the app and database are closed and built again', async () => {
    const first = await start('restart.db');
    const guest = (await first.app.inject({ method: 'POST', url: '/v1/guests', headers: CLIENT_HEADERS, payload: {} })).json<{ token: string }>();
    const put = await first.app.inject({ method: 'PUT', url: '/v1/save', headers: auth(guest.token), payload: { writeId: 'w1', baseRevision: 0, clientSaveVersion: 1, blob: 'kept é blob' } });
    expect(put.statusCode).toBe(200);
    await first.app.close();

    const second = await start('restart.db');
    const res = await second.app.inject({ method: 'GET', url: '/v1/save', headers: auth(guest.token) });
    await second.app.close();
    expect(res.json()).toMatchObject({ hasSave: true, revision: 1, blob: 'kept é blob' });
  });
});
