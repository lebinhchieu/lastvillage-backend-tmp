import { describe, expect, it } from 'vitest';
import { AppleTokenError, verifyAppleToken, type AppleKeySource } from '../src/platform/appleToken.ts';
import { BUNDLE_ID, goodClaims, makeKeyPair, sha256Hex, signToken } from './appleHelpers.ts';

const NOW = 1_793_600_000_000;
const RAW = 'a-raw-nonce-of-16-chars-or-more';
const good = makeKeyPair();
const other = makeKeyPair();
const short = makeKeyPair(1024);

const keys: AppleKeySource = {
  get: async (kid) => (kid === 'k1' ? good.publicKey : kid === 'short' ? short.publicKey : undefined),
};
const claims = (extra: Record<string, unknown> = {}) => goodClaims(NOW, RAW, extra);
const run = (token: string, raw = RAW) => verifyAppleToken(token, raw, [BUNDLE_ID], NOW, keys);
const sign = (c: unknown, header: Record<string, unknown> = {}, key = good.privateKey) =>
  signToken(key, c, { kid: 'k1', ...header });

function without(c: Record<string, unknown>, field: string) {
  const copy = { ...c };
  delete copy[field];
  return copy;
}

describe('verifyAppleToken (V1, V2, V3)', () => {
  it('accepts a good token and returns only the hash of sub', async () => {
    const result = await run(sign(claims()));
    expect(Object.keys(result)).toEqual(['subHash']);
    expect(result.subHash).toBe(sha256Hex('001234.abcdef.5678'));
  });

  it('accepts aud as an array and exp inside the 60 s leeway', async () => {
    await run(sign(claims({ aud: ['x', BUNDLE_ID], exp: Math.floor(NOW / 1000) - 30 })));
  });

  const rows: [string, () => string, string][] = [
    ['alg none', () => sign(claims(), { alg: 'none' }), 'unsupported_alg'],
    ['alg HS256', () => sign(claims(), { alg: 'HS256' }), 'unsupported_alg'],
    [
      'jwk header, known kid, attacker key',
      () => sign(claims(), { jwk: other.publicKey.export({ format: 'jwk' }) }, other.privateKey),
      'bad_signature',
    ],
    [
      'jwk header, unknown kid',
      () => sign(claims(), { kid: 'evil', jwk: other.publicKey.export({ format: 'jwk' }) }, other.privateKey),
      'unknown_kid',
    ],
    ['unknown kid', () => sign(claims(), { kid: 'nope' }), 'unknown_kid'],
    ['modulus under 2048', () => sign(claims(), { kid: 'short' }, short.privateKey), 'bad_signature'],
    [
      'tampered payload',
      () => {
        const [h, , s] = sign(claims()).split('.') as [string, string, string];
        return `${h}.${Buffer.from(JSON.stringify(claims({ sub: 'other' }))).toString('base64url')}.${s}`;
      },
      'bad_signature',
    ],
    ['wrong iss', () => sign(claims({ iss: 'https://evil.example' })), 'wrong_issuer'],
    ['wrong aud', () => sign(claims({ aud: 'com.other.app' })), 'wrong_audience'],
    ['expired beyond leeway', () => sign(claims({ exp: Math.floor(NOW / 1000) - 61 })), 'expired'],
    ['iat in the future', () => sign(claims({ iat: Math.floor(NOW / 1000) + 61 })), 'not_yet_valid'],
    ['nonce wrong', () => sign(claims({ nonce: sha256Hex('another') })), 'nonce_mismatch'],
    ['nonce uppercase hex', () => sign(claims({ nonce: sha256Hex(RAW).toUpperCase() })), 'nonce_mismatch'],
    ['nonce missing', () => sign(without(claims(), 'nonce')), 'nonce_mismatch'],
    ['sub missing', () => sign(without(claims(), 'sub')), 'no_sub'],
    ['payload null', () => sign('null'), 'malformed'],
    ['payload array', () => sign('[1]'), 'malformed'],
    ['payload garbage', () => sign('not json SECRET-PIECE'), 'malformed'],
    ['two parts', () => 'aaa.bbb', 'malformed'],
    ['over 4096 chars', () => `a.b.${'c'.repeat(4100)}`, 'malformed'],
  ];

  it.each(rows)('rejects: %s', async (_name, make, reason) => {
    const error = await run(make()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AppleTokenError);
    expect((error as AppleTokenError).reason).toBe(reason);
    // V2: one fixed message for every reason, nothing from the token inside it
    expect((error as AppleTokenError).message).toBe('apple identity token rejected');
  });

  it('rejects a nonce that does not match the raw nonce sent', async () => {
    await expect(run(sign(claims()), 'different-raw-nonce-0000')).rejects.toMatchObject({
      reason: 'nonce_mismatch',
    });
  });
});
