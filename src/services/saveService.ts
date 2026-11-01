import { AppError } from '../domain/errors.ts';
import type { AccountId, SaveRow } from '../domain/types.ts';
import type { Clock } from '../platform/clock.ts';
import type { SaveRepo } from '../repositories/saveRepo.ts';

export interface SaveReply {
  hasSave: boolean;
  revision: number;
  clientSaveVersion: number;
  blob: string;
  updatedAtMs: number;
  serverTimeMs: number;
}

export interface PutSaveInput {
  writeId: string;
  baseRevision: number;
  clientSaveVersion: number;
  blob: string;
}

export interface PutSaveReply {
  revision: number;
  updatedAtMs: number;
  serverTimeMs: number;
}

/** R6 and R7. The blob is an opaque string: never parsed, trimmed or re-encoded. */
export class SaveService {
  private readonly saves: SaveRepo;
  private readonly clock: Clock;
  private readonly maxBytes: number;

  constructor(saves: SaveRepo, clock: Clock, maxBytes: number) {
    this.saves = saves;
    this.clock = clock;
    this.maxBytes = maxBytes;
  }

  async getSave(accountId: AccountId): Promise<SaveReply> {
    const row = await this.saves.get(accountId);
    const serverTimeMs = this.clock.nowMs();
    if (!row) return { hasSave: false, revision: 0, clientSaveVersion: 0, blob: '', updatedAtMs: 0, serverTimeMs };
    return {
      hasSave: true,
      revision: row.revision,
      clientSaveVersion: row.clientSaveVersion,
      blob: row.blob,
      updatedAtMs: row.updatedAtMs,
      serverTimeMs,
    };
  }

  async putSave(accountId: AccountId, input: PutSaveInput): Promise<PutSaveReply> {
    if (Buffer.byteLength(input.blob, 'utf8') > this.maxBytes) {
      throw new AppError('payload_too_large', 413, 'Save is too large');
    }
    const write = {
      blob: input.blob,
      clientSaveVersion: input.clientSaveVersion,
      lastWriteId: input.writeId,
      nowMs: this.clock.nowMs(),
    };
    const result =
      input.baseRevision === 0
        ? await this.saves.insertFirst(accountId, write)
        : await this.saves.compareAndSwap(accountId, input.baseRevision, write);
    if (result.ok) return { revision: result.revision, updatedAtMs: result.updatedAtMs, serverTimeMs: write.nowMs };

    const current = result.current;
    // Replay: the same attempt already won (it is the last write and it made this revision).
    if (current && current.lastWriteId === input.writeId && current.revision === input.baseRevision + 1) {
      return { revision: current.revision, updatedAtMs: current.updatedAtMs, serverTimeMs: write.nowMs };
    }
    throw conflict(current);
  }
}

function conflict(current: SaveRow | null): AppError {
  const extra = current
    ? { serverRevision: current.revision, clientSaveVersion: current.clientSaveVersion, blob: current.blob, updatedAtMs: current.updatedAtMs }
    : { serverRevision: 0, clientSaveVersion: 0, blob: '', updatedAtMs: 0 };
  return new AppError('revision_conflict', 409, 'Revision conflict', extra);
}
