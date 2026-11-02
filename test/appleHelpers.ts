import { createHash, createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { FetchFn } from '../src/platform/appleKeys.ts';

export const BUNDLE_ID = 'com.example.lastvillage';
export const ISSUER = 'https://appleid.apple.com';

export interface TestKeyPair {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export function makeKeyPair(modulusLength = 2048): TestKeyPair {
  return generateKeyPairSync('rsa', { modulusLength });
}

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Builds a JWT by hand (no library). `header` fields override the RS256 default. */
export function signToken(privateKey: KeyObject, claims: unknown, header: Record<string, unknown> = {}): string {
  const head = b64({ alg: 'RS256', kid: 'test-kid', ...header });
  const body = typeof claims === 'string' ? Buffer.from(claims).toString('base64url') : b64(claims);
  const signer = createSign('RSA-SHA256');
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${signer.sign(privateKey).toString('base64url')}`;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Good claims for `nowMs`, a raw nonce and the test bundle id. */
export function goodClaims(nowMs: number, rawNonce: string, extra: Record<string, unknown> = {}) {
  const now = Math.floor(nowMs / 1000);
  return {
    iss: ISSUER,
    aud: BUNDLE_ID,
    iat: now,
    exp: now + 600,
    sub: '001234.abcdef.5678',
    nonce: sha256Hex(rawNonce),
    ...extra,
  };
}

export function jwksFor(entries: { kid: string; publicKey: KeyObject }[]): { keys: unknown[] } {
  return {
    keys: entries.map(({ kid, publicKey }) => ({
      ...publicKey.export({ format: 'jwk' }),
      kid,
      use: 'sig',
      alg: 'RS256',
    })),
  };
}

export interface FakeFetch {
  fn: FetchFn;
  calls: () => number;
  /** Replaces what the next calls do. */
  respond: (next: () => Response | Promise<Response>) => void;
}

/** A fetch the test controls and counts. It never reaches the network. */
export function fakeFetch(first: () => Response | Promise<Response>): FakeFetch {
  let count = 0;
  let current = first;
  return {
    fn: async () => {
      count += 1;
      return current();
    },
    calls: () => count,
    respond: (next) => {
      current = next;
    },
  };
}

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
