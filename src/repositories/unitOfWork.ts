import type { AccountRepo } from './accountRepo.ts';
import type { CredentialRepo } from './credentialRepo.ts';
import type { LinkCodeRepo } from './linkCodeRepo.ts';
import type { SaveRepo } from './saveRepo.ts';

export interface Repositories {
  accounts: AccountRepo;
  credentials: CredentialRepo;
  linkCodes: LinkCodeRepo;
  saves: SaveRepo;
}

export interface UnitOfWork {
  /**
   * Runs `fn` in one transaction: commit when it resolves, roll back every write when it throws.
   * Never call `run` inside `fn` (it would wait for itself and never finish): services call `run`
   * once and use only the `repos` it gives.
   */
  run<T>(fn: (repos: Repositories) => Promise<T>): Promise<T>;
}
