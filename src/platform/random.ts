import { randomBytes } from 'node:crypto';

export interface Random {
  bytes(length: number): Uint8Array;
}

export class CryptoRandom implements Random {
  bytes(length: number): Uint8Array {
    return randomBytes(length);
  }
}

/** Formats 16 random bytes as a version-4 UUID string. */
export function uuidV4(random: Random): string {
  const b = Uint8Array.from(random.bytes(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
