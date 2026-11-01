import type { AccountId, SaveRow, SaveWrite, SaveWriteResult } from '../domain/types.ts';

export interface SaveRepo {
  get(accountId: AccountId): Promise<SaveRow | null>;
  /** First write (baseRevision 0). A key clash is a conflict result, not a throw. */
  insertFirst(accountId: AccountId, write: SaveWrite): Promise<SaveWriteResult>;
  /** `UPDATE ... WHERE account_id=? AND revision=?`. A wrong base writes nothing and returns the current row. */
  compareAndSwap(accountId: AccountId, baseRevision: number, write: SaveWrite): Promise<SaveWriteResult>;
}
