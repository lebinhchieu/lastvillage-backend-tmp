import type { AccountId, Profile } from '../domain/types.ts';

export interface ProfileRepo {
  /**
   * Takes the next player number from a counter that holds no account reference, and inserts the
   * profile with an empty display name. Call it inside `UnitOfWork.run`.
   */
  insertNew(accountId: AccountId, nowMs: number): Promise<Profile>;
  get(accountId: AccountId): Promise<Profile | null>;
  /** Returns the updated profile, or null when the profile row does not exist. */
  setName(accountId: AccountId, displayName: string, nowMs: number): Promise<Profile | null>;
}
