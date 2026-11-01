import type { AccountId, LinkCode } from '../domain/types.ts';

export interface LinkCodeRepo {
  /** Ends the account's earlier unused codes (sets `used_at`). Returns how many it ended. */
  endUnused(accountId: AccountId, nowMs: number): Promise<number>;
  insert(code: LinkCode): Promise<void>;
  /** Single-use spend. Returns the code's account, or null when unknown, used or expired (`expires_at > now`). */
  spend(codeHash: string, nowMs: number): Promise<{ accountId: AccountId } | null>;
}
