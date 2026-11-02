/** Domain rows. Ids are UUID text, hashes are hex SHA-256, times are integer ms since the Unix epoch (UTC). */
export type AccountId = string;

export interface Account {
  id: AccountId;
  createdAtMs: number;
}

export interface DeviceCredential {
  id: string;
  accountId: AccountId;
  tokenHash: string;
  createdAtMs: number;
  lastSeenAtMs: number;
}

export interface LinkCode {
  codeHash: string;
  accountId: AccountId;
  createdAtMs: number;
  expiresAtMs: number;
  usedAtMs: number | null;
}

/** One save slot per account. `blob` is opaque UTF-8 text; the server never parses it. */
export interface SaveRow {
  accountId: AccountId;
  revision: number;
  blob: string;
  clientSaveVersion: number;
  sizeBytes: number;
  lastWriteId: string;
  updatedAtMs: number;
}

/** What a writer supplies; the repository sets `revision`, `sizeBytes` and `updatedAtMs`. */
export interface SaveWrite {
  blob: string;
  clientSaveVersion: number;
  lastWriteId: string;
  nowMs: number;
}

export type SaveWriteResult =
  | { ok: true; revision: number; updatedAtMs: number }
  | { ok: false; current: SaveRow | null };

/** One per account. `playerNumber` comes from a counter that holds no account reference and is never reused. */
export interface Profile {
  accountId: AccountId;
  playerNumber: number;
  /** `''` = never set. */
  displayName: string;
  updatedAtMs: number;
}

/** The link between an account and an Apple identity. Only the SHA-256 hex of the Apple `sub` is kept. */
export interface AppleIdentity {
  accountId: AccountId;
  subHash: string;
  linkedAtMs: number;
}

export type AppleIdentityInsertResult = { ok: true } | { ok: false };
