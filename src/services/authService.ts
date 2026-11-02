import { createHash } from 'node:crypto';
import { AppError } from '../domain/errors.ts';
import type { AccountId } from '../domain/types.ts';
import type { Clock } from '../platform/clock.ts';
import { uuidV4, type Random } from '../platform/random.ts';
import type { CredentialRepo } from '../repositories/credentialRepo.ts';
import type { UnitOfWork } from '../repositories/unitOfWork.ts';

const TOKEN_BYTES = 32;
/** `last_seen_at` is written at most once per hour per credential (no write on every request). */
export const TOUCH_INTERVAL_MS = 3_600_000;

/** SHA-256 hex of a token. The database holds only this, never the token. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface AuthInfo {
  accountId: AccountId;
  credentialId: string;
}

export interface Guest {
  accountId: AccountId;
  token: string;
  revision: 0;
  serverTimeMs: number;
}

export class AuthService {
  private readonly uow: UnitOfWork;
  private readonly credentials: CredentialRepo;
  private readonly clock: Clock;
  private readonly random: Random;

  constructor(uow: UnitOfWork, credentials: CredentialRepo, clock: Clock, random: Random) {
    this.uow = uow;
    this.credentials = credentials;
    this.clock = clock;
    this.random = random;
  }

  /** R3: one account and its first credential, in one transaction. The token is returned once. */
  async createGuest(): Promise<Guest> {
    const now = this.clock.nowMs();
    const accountId = uuidV4(this.random);
    const token = Buffer.from(this.random.bytes(TOKEN_BYTES)).toString('base64url');
    await this.uow.run(async (repos) => {
      await repos.accounts.insert({ id: accountId, createdAtMs: now });
      await repos.profiles.insertNew(accountId, now);
      await repos.credentials.insert({
        id: uuidV4(this.random),
        accountId,
        tokenHash: hashToken(token),
        createdAtMs: now,
        lastSeenAtMs: now,
      });
    });
    return { accountId, token, revision: 0, serverTimeMs: now };
  }

  /** Same 401 for a missing, unknown or deleted-account token. */
  async authenticate(token: string | null): Promise<AuthInfo> {
    const credential = token ? await this.credentials.findByTokenHash(hashToken(token)) : null;
    if (!credential) throw new AppError('unauthorized', 401, 'Missing or invalid token');
    const now = this.clock.nowMs();
    if (now - credential.lastSeenAtMs >= TOUCH_INTERVAL_MS) await this.credentials.touch(credential.id, now);
    return { accountId: credential.accountId, credentialId: credential.id };
  }

  /** R8: hard delete of the account and everything under it, in one transaction. */
  async deleteAccount(accountId: AccountId): Promise<void> {
    await this.uow.run((repos) => repos.accounts.deleteAccount(accountId));
  }
}
