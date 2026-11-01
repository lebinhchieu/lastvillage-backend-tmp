import { AppError } from '../domain/errors.ts';
import type { AccountId } from '../domain/types.ts';
import type { Clock } from '../platform/clock.ts';
import type { FailureCounter } from '../platform/failureCounter.ts';
import * as linkCode from '../platform/linkCode.ts';
import { uuidV4, type Random } from '../platform/random.ts';
import type { UnitOfWork } from '../repositories/unitOfWork.ts';
import { hashToken } from './authService.ts';

export const LINK_CODE_LIFE_MS = 600_000;
const TOKEN_BYTES = 32;

export interface MadeCode {
  code: string;
  expiresAtMs: number;
  serverTimeMs: number;
}

export interface Redeemed {
  accountId: AccountId;
  token: string;
  hasSave: boolean;
  revision: number;
  serverTimeMs: number;
}

export class LinkService {
  private readonly uow: UnitOfWork;
  private readonly clock: Clock;
  private readonly random: Random;
  private readonly failures: FailureCounter;

  constructor(uow: UnitOfWork, clock: Clock, random: Random, failures: FailureCounter) {
    this.uow = uow;
    this.clock = clock;
    this.random = random;
    this.failures = failures;
  }

  /** R4: end the earlier unused code and insert the new one in one transaction. */
  async createCode(accountId: AccountId): Promise<MadeCode> {
    const now = this.clock.nowMs();
    const plain = linkCode.generate(this.random);
    const expiresAtMs = now + LINK_CODE_LIFE_MS;
    await this.uow.run(async (repos) => {
      await repos.linkCodes.endUnused(accountId, now);
      await repos.linkCodes.insert({
        codeHash: linkCode.hash(plain),
        accountId,
        createdAtMs: now,
        expiresAtMs,
        usedAtMs: null,
      });
    });
    return { code: linkCode.format(plain), expiresAtMs, serverTimeMs: now };
  }

  /** R5. The failure check runs first, so a blocked IP gets 429 even with the right code. */
  async redeem(code: string, ip: string): Promise<Redeemed> {
    const wait = this.failures.blockedForSec(ip);
    if (wait !== null) throw new AppError('rate_limited', 429, 'Too many requests', { retryAfterSec: wait });

    const normalised = linkCode.normalise(code);
    const result = normalised ? await this.spendAndLink(normalised) : null;
    if (!result) {
      this.failures.record(ip);
      throw new AppError('link_code_invalid', 404, 'Link Code is not valid');
    }
    return result;
  }

  private spendAndLink(code: string): Promise<Redeemed | null> {
    const now = this.clock.nowMs();
    const token = Buffer.from(this.random.bytes(TOKEN_BYTES)).toString('base64url');
    return this.uow.run(async (repos) => {
      const spent = await repos.linkCodes.spend(linkCode.hash(code), now);
      if (!spent) return null;
      await repos.credentials.insert({
        id: uuidV4(this.random),
        accountId: spent.accountId,
        tokenHash: hashToken(token),
        createdAtMs: now,
        lastSeenAtMs: now,
      });
      const save = await repos.saves.get(spent.accountId);
      return {
        accountId: spent.accountId,
        token,
        hasSave: save !== null,
        revision: save?.revision ?? 0,
        serverTimeMs: now,
      };
    });
  }
}
