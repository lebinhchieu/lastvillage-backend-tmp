import { createHash } from 'node:crypto';
import type { Random } from './random.ts';

/** Crockford base32: 0-9 and A-Z without I, L, O, U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 8;
const CODE_BYTES = 5;

/** 8 characters from 5 random bytes (40 bits). Pure apart from the injected `Random`. */
export function generate(random: Random): string {
  const bytes = random.bytes(CODE_BYTES);
  let bits = 0n;
  for (let i = 0; i < CODE_BYTES; i++) bits = (bits << 8n) | BigInt(bytes[i]! & 0xff);
  let out = '';
  for (let i = CODE_LENGTH - 1; i >= 0; i--) out += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
  return out;
}

/** Upper-case, drop `-` and spaces, read I/L as 1 and O as 0. Null unless exactly 8 valid characters. */
export function normalise(input: string): string | null {
  const text = input
    .toUpperCase()
    .replace(/[-\s]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  if (text.length !== CODE_LENGTH) return null;
  for (const ch of text) if (!ALPHABET.includes(ch)) return null;
  return text;
}

/** `XXXX-XXXX` for display. */
export function format(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** SHA-256 hex of the normalised code. The database holds only this. */
export function hash(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}
