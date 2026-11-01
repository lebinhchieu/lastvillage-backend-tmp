import type { Account, AccountId } from '../domain/types.ts';

export interface AccountRepo {
  insert(account: Account): Promise<void>;
  get(id: AccountId): Promise<Account | null>;
  /**
   * Hard delete (PO decision 03): removes the account and every row that belongs to it.
   * No flag, no tombstone. Call it inside `UnitOfWork.run`.
   */
  deleteAccount(id: AccountId): Promise<void>;
}
