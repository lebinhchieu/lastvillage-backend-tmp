import { AppError } from '../domain/errors.ts';
import { formatPlayerId } from '../domain/playerId.ts';
import type { AccountId } from '../domain/types.ts';
import type { Clock } from '../platform/clock.ts';
import { validDisplayName } from '../platform/displayName.ts';
import type { UnitOfWork } from '../repositories/unitOfWork.ts';

/** The contract's Profile object plus `serverTimeMs`. */
export interface ProfileView {
  displayName: string;
  playerId: string;
  appleLinked: boolean;
  serverTimeMs: number;
}

export class ProfileService {
  private readonly uow: UnitOfWork;
  private readonly clock: Clock;

  constructor(uow: UnitOfWork, clock: Clock) {
    this.uow = uow;
    this.clock = clock;
  }

  /** R11. A missing profile means the account was deleted after the auth check: 401, never 500. */
  async get(accountId: AccountId): Promise<ProfileView> {
    return this.uow.run(async (repos) => {
      const profile = await repos.profiles.get(accountId);
      if (!profile) throw missing();
      const identity = await repos.appleIdentities.findByAccount(accountId);
      return this.view(profile.displayName, profile.playerNumber, identity !== null);
    });
  }

  /** R12. The caller's schema already bounded the input length. */
  async setName(accountId: AccountId, input: string): Promise<ProfileView> {
    const name = validDisplayName(input);
    if (name === null) throw new AppError('invalid_request', 400, 'Request does not match the schema');
    const now = this.clock.nowMs();
    return this.uow.run(async (repos) => {
      const profile = await repos.profiles.setName(accountId, name, now);
      if (!profile) throw missing();
      const identity = await repos.appleIdentities.findByAccount(accountId);
      return this.view(profile.displayName, profile.playerNumber, identity !== null);
    });
  }

  private view(displayName: string, playerNumber: number, appleLinked: boolean): ProfileView {
    return { displayName, playerId: formatPlayerId(playerNumber), appleLinked, serverTimeMs: this.clock.nowMs() };
  }
}

function missing(): AppError {
  return new AppError('unauthorized', 401, 'Missing or invalid token');
}
