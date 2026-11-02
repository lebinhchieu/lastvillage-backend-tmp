import { AppError } from '../domain/errors.ts';
import { formatPlayerId } from '../domain/playerId.ts';
import type { AccountId } from '../domain/types.ts';
import type { Clock } from '../platform/clock.ts';
import {
  AppleTokenError,
  AppleUnavailableError,
  verifyAppleToken,
  type AppleKeySource,
  type AppleTokenReason,
} from '../platform/appleToken.ts';
import { uuidV4, type Random } from '../platform/random.ts';
import type { Repositories, UnitOfWork } from '../repositories/unitOfWork.ts';
import { hashToken } from './authService.ts';

const TOKEN_BYTES = 32;

/** Reason codes that go to the server log only (contract S4). */
export type RejectReason = AppleTokenReason | 'keys_unavailable' | 'not_configured';

export interface AppleSignIn {
  created: boolean;
  accountId: AccountId;
  token: string;
  hasSave: boolean;
  revision: number;
  displayName: string;
  playerId: string;
  appleLinked: true;
  serverTimeMs: number;
}

export interface AppleLinked {
  displayName: string;
  playerId: string;
  appleLinked: true;
  serverTimeMs: number;
}

/** Thrown inside `run` so the whole transaction rolls back before a retry. */
class IdentityClash extends Error {}

export class AppleAuthService {
  private readonly uow: UnitOfWork;
  private readonly keys: AppleKeySource;
  private readonly clock: Clock;
  private readonly random: Random;
  private readonly clientIds: readonly string[];

  constructor(uow: UnitOfWork, keys: AppleKeySource, clock: Clock, random: Random, clientIds: readonly string[]) {
    this.uow = uow;
    this.keys = keys;
    this.clock = clock;
    this.random = random;
    this.clientIds = clientIds;
  }

  /**
   * Checks the token and returns the hash of the Apple `sub`. It may fetch keys, so it always runs
   * BEFORE `uow.run`: nothing inside a transaction waits for the network. Any failure becomes an
   * AppError here, so the error handler never sees a verifier error (that would be a 500).
   */
  private async verify(token: string, nonce: string, onReject: (reason: RejectReason) => void): Promise<string> {
    try {
      if (this.clientIds.length === 0) throw new AppleUnavailableError('not_configured');
      const verified = await verifyAppleToken(token, nonce, this.clientIds, this.clock.nowMs(), this.keys);
      return verified.subHash;
    } catch (err) {
      if (err instanceof AppleUnavailableError) {
        onReject(err.reason);
        throw new AppError('apple_unavailable', 503, 'Apple sign-in is not available');
      }
      // A verifier error carries a closed reason. Anything else is a bug: its text could quote the
      // input, so it is not logged; it is treated as a malformed token.
      onReject(err instanceof AppleTokenError ? err.reason : 'malformed');
      throw new AppError('apple_token_invalid', 403, 'Apple identity token was rejected');
    }
  }

  /** R9: sign in (known identity) or create an account. */
  async signIn(token: string, nonce: string, onReject: (reason: RejectReason) => void): Promise<AppleSignIn> {
    const subHash = await this.verify(token, nonce, onReject);
    // A clash cannot happen on SQLite's single queue; the retry keeps the code Postgres-ready.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.uow.run((repos) => this.signInTx(repos, subHash));
      } catch (err) {
        if (!(err instanceof IdentityClash)) throw err;
      }
    }
    throw new AppError('internal_error', 500, 'Internal error');
  }

  private async signInTx(repos: Repositories, subHash: string): Promise<AppleSignIn> {
    const now = this.clock.nowMs();
    const deviceToken = Buffer.from(this.random.bytes(TOKEN_BYTES)).toString('base64url');
    const known = await repos.appleIdentities.findBySubHash(subHash);
    let accountId: AccountId;
    if (known) {
      accountId = known.accountId;
    } else {
      accountId = uuidV4(this.random);
      await repos.accounts.insert({ id: accountId, createdAtMs: now });
      await repos.profiles.insertNew(accountId, now);
      const inserted = await repos.appleIdentities.insert({ accountId, subHash, linkedAtMs: now });
      if (!inserted.ok) throw new IdentityClash();
    }
    await repos.credentials.insert({
      id: uuidV4(this.random),
      accountId,
      tokenHash: hashToken(deviceToken),
      createdAtMs: now,
      lastSeenAtMs: now,
    });
    const profile = await repos.profiles.get(accountId);
    if (!profile) throw new AppError('internal_error', 500, 'Internal error');
    const save = await repos.saves.get(accountId);
    return {
      created: known === null,
      accountId,
      token: deviceToken,
      hasSave: save !== null,
      revision: save?.revision ?? 0,
      displayName: profile.displayName,
      playerId: formatPlayerId(profile.playerNumber),
      appleLinked: true,
      serverTimeMs: now,
    };
  }

  /** R10: link an Apple identity to the caller's account. The sub is checked first, then the account. */
  async link(accountId: AccountId, token: string, nonce: string, onReject: (reason: RejectReason) => void): Promise<AppleLinked> {
    const subHash = await this.verify(token, nonce, onReject);
    const now = this.clock.nowMs();
    return this.uow.run(async (repos) => {
      const decide = async (): Promise<'linked' | 'free'> => {
        const owner = await repos.appleIdentities.findBySubHash(subHash);
        if (owner) {
          if (owner.accountId === accountId) return 'linked';
          throw new AppError('apple_identity_in_use', 409, 'Apple identity is linked to another account');
        }
        if (await repos.appleIdentities.findByAccount(accountId)) {
          throw new AppError('account_already_linked', 409, 'Account is linked to another Apple identity');
        }
        return 'free';
      };
      if ((await decide()) === 'free') {
        const inserted = await repos.appleIdentities.insert({ accountId, subHash, linkedAtMs: now });
        // A parallel call won: read again and answer the same 409 as the read path, never 500.
        if (!inserted.ok && (await decide()) === 'free') throw new AppError('internal_error', 500, 'Internal error');
      }
      const profile = await repos.profiles.get(accountId);
      if (!profile) throw new AppError('unauthorized', 401, 'Missing or invalid token');
      return {
        displayName: profile.displayName,
        playerId: formatPlayerId(profile.playerNumber),
        appleLinked: true,
        serverTimeMs: now,
      };
    });
  }
}
