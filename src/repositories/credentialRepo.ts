import type { AccountId, DeviceCredential } from '../domain/types.ts';

export interface CredentialRepo {
  insert(credential: DeviceCredential): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<DeviceCredential | null>;
  touch(id: string, nowMs: number): Promise<void>;
  countForAccount(accountId: AccountId): Promise<number>;
}
