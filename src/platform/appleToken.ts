import { createHash, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

/** Fixed reasons from contract S4/S8. They go to the server log only, never to the client. */
export type AppleTokenReason =
  | 'malformed'
  | 'unsupported_alg'
  | 'unknown_kid'
  | 'bad_signature'
  | 'wrong_issuer'
  | 'wrong_audience'
  | 'expired'
  | 'not_yet_valid'
  | 'no_sub'
  | 'nonce_mismatch';

/** The token is rejected. The message is fixed on purpose: it never holds a piece of the token. */
export class AppleTokenError extends Error {
  readonly reason: AppleTokenReason;

  constructor(reason: AppleTokenReason) {
    super('apple identity token rejected');
    this.name = 'AppleTokenError';
    this.reason = reason;
  }
}

/** Apple's keys cannot decide (not configured, or fetch failed and no usable cache). Maps to 503. */
export class AppleUnavailableError extends Error {
  readonly reason: 'keys_unavailable' | 'not_configured';

  constructor(reason: 'keys_unavailable' | 'not_configured') {
    super('apple sign-in unavailable');
    this.name = 'AppleUnavailableError';
    this.reason = reason;
  }
}

/** Where the verifier gets keys. Only this source is used: the token's own key fields are ignored. */
export interface AppleKeySource {
  /** The key for `kid`, or undefined when Apple has no such key. Throws AppleUnavailableError. */
  get(kid: string): Promise<KeyObject | undefined>;
}

export const APPLE_ISSUER = 'https://appleid.apple.com';
export const MAX_TOKEN_CHARS = 4096;
const LEEWAY_MS = 60_000;
const MIN_MODULUS_BITS = 2048;
const SUB_MAX = 255;
const PART = /^[A-Za-z0-9_-]+$/;

export interface VerifiedApple {
  /** SHA-256 hex of Apple's `sub`. The `sub` and every other claim are dropped here. */
  subHash: string;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Decodes one JWT part into a JSON object. Native parse errors quote their input, so none escapes. */
function decodeObject(part: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new AppleTokenError('malformed');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppleTokenError('malformed');
  }
  return value as Record<string, unknown>;
}

/**
 * Verifies an Apple identity token (contract S8). RS256 only; the key comes from `keys` by `kid`.
 * Every failure is an AppleTokenError with a fixed reason; a keys failure is an AppleUnavailableError.
 */
export async function verifyAppleToken(
  token: string,
  rawNonce: string,
  clientIds: readonly string[],
  nowMs: number,
  keys: AppleKeySource,
): Promise<VerifiedApple> {
  if (token.length > MAX_TOKEN_CHARS) throw new AppleTokenError('malformed');
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => PART.test(p))) throw new AppleTokenError('malformed');
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  const header = decodeObject(headerPart);
  const payload = decodeObject(payloadPart);

  // Only RS256: blocks `none` and HS256 key confusion. jku, x5u, x5c and jwk are never read.
  if (header['alg'] !== 'RS256') throw new AppleTokenError('unsupported_alg');
  const kid = header['kid'];
  if (typeof kid !== 'string' || kid.length === 0) throw new AppleTokenError('malformed');

  const key = await keys.get(kid);
  if (!key) throw new AppleTokenError('unknown_kid');
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_MODULUS_BITS) {
    throw new AppleTokenError('bad_signature');
  }
  let signatureOk = false;
  try {
    signatureOk = verify(
      'RSA-SHA256',
      Buffer.from(`${headerPart}.${payloadPart}`, 'utf8'),
      key,
      Buffer.from(signaturePart, 'base64url'),
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) throw new AppleTokenError('bad_signature');

  // Claims are read only after the signature holds.
  if (payload['iss'] !== APPLE_ISSUER) throw new AppleTokenError('wrong_issuer');
  const aud = payload['aud'];
  const audList: unknown[] = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
  if (!audList.some((a) => typeof a === 'string' && clientIds.includes(a))) {
    throw new AppleTokenError('wrong_audience');
  }
  const exp = payload['exp'];
  const iat = payload['iat'];
  if (typeof exp !== 'number' || !Number.isFinite(exp) || typeof iat !== 'number' || !Number.isFinite(iat)) {
    throw new AppleTokenError('malformed');
  }
  if (exp * 1000 <= nowMs - LEEWAY_MS) throw new AppleTokenError('expired');
  if (iat * 1000 > nowMs + LEEWAY_MS) throw new AppleTokenError('not_yet_valid');
  const sub = payload['sub'];
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > SUB_MAX) throw new AppleTokenError('no_sub');

  const claim = payload['nonce'];
  const expected = Buffer.from(sha256Hex(rawNonce), 'utf8');
  const got = typeof claim === 'string' ? Buffer.from(claim, 'utf8') : Buffer.alloc(0);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    throw new AppleTokenError('nonce_mismatch');
  }

  return { subHash: sha256Hex(sub) };
}
