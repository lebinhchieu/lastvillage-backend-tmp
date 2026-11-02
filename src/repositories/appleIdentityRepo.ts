import type { AccountId, AppleIdentity, AppleIdentityInsertResult } from '../domain/types.ts';

export interface AppleIdentityRepo {
  findBySubHash(subHash: string): Promise<AppleIdentity | null>;
  findByAccount(accountId: AccountId): Promise<AppleIdentity | null>;
  /** `{ ok: false }` when the `subHash` or the account already has a row. A clash never throws. */
  insert(identity: AppleIdentity): Promise<AppleIdentityInsertResult>;
}
