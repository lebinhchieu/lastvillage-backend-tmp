import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SaveWrite } from '../../src/domain/types.ts';
import type { Repositories, UnitOfWork } from '../../src/repositories/unitOfWork.ts';

export interface RepoHarness {
  repos: Repositories;
  uow: UnitOfWork;
  /** Names of the tables where `value` appears in any column of any row (driver-specific scan). */
  tablesHolding(value: string): string[];
}

const NOW = 1_793_600_000_000;
const write = (blob: string, writeId = randomUUID()): SaveWrite => ({
  blob,
  clientSaveVersion: 3,
  lastWriteId: writeId,
  nowMs: NOW,
});

/** The same suite runs against SQLite now and Postgres later: pass a factory that gives a fresh, migrated store. */
export function repositoryContract(name: string, make: () => Promise<RepoHarness> | RepoHarness): void {
  async function addAccount(h: RepoHarness, tag: string) {
    const accountId = randomUUID();
    await h.repos.accounts.insert({ id: accountId, createdAtMs: NOW });
    const tokenHash = `tokenhash-${tag}-${randomUUID()}`;
    const codeHash = `codehash-${tag}-${randomUUID()}`;
    await h.repos.credentials.insert({ id: randomUUID(), accountId, tokenHash, createdAtMs: NOW, lastSeenAtMs: NOW });
    await h.repos.linkCodes.insert({ codeHash, accountId, createdAtMs: NOW, expiresAtMs: NOW + 600_000, usedAtMs: null });
    await h.repos.saves.insertFirst(accountId, write(`blob-${tag}`));
    return { accountId, tokenHash, codeHash };
  }

  describe(`repository contract: ${name}`, () => {
    it('SaveRepo CAS: right base writes and bumps by 1; wrong base writes nothing', async () => {
      const h = await make();
      const accountId = randomUUID();
      await h.repos.accounts.insert({ id: accountId, createdAtMs: NOW });
      expect(await h.repos.saves.insertFirst(accountId, write('v1'))).toEqual({ ok: true, revision: 1, updatedAtMs: NOW });

      expect(await h.repos.saves.compareAndSwap(accountId, 1, write('v2'))).toEqual({ ok: true, revision: 2, updatedAtMs: NOW });
      expect((await h.repos.saves.get(accountId))?.blob).toBe('v2');

      const stale = await h.repos.saves.compareAndSwap(accountId, 1, write('stale'));
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.current?.revision).toBe(2);
      const row = await h.repos.saves.get(accountId);
      expect(row?.blob).toBe('v2');
      expect(row?.revision).toBe(2);
    });

    it('SaveRepo CAS: two writers with the same baseRevision give exactly one success', async () => {
      const h = await make();
      const accountId = randomUUID();
      await h.repos.accounts.insert({ id: accountId, createdAtMs: NOW });
      await h.repos.saves.insertFirst(accountId, write('v1'));
      // better-sqlite3 is synchronous: this proves the CAS rule, not real parallelism.
      const results = await Promise.all([
        h.repos.saves.compareAndSwap(accountId, 1, write('a')),
        h.repos.saves.compareAndSwap(accountId, 1, write('b')),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect((await h.repos.saves.get(accountId))?.revision).toBe(2);
    });

    it('SaveRepo: first write with baseRevision 0 fails (conflict result, no throw) when a row exists', async () => {
      const h = await make();
      const accountId = randomUUID();
      await h.repos.accounts.insert({ id: accountId, createdAtMs: NOW });
      await h.repos.saves.insertFirst(accountId, write('first'));
      const again = await h.repos.saves.insertFirst(accountId, write('second'));
      expect(again.ok).toBe(false);
      if (!again.ok) expect(again.current?.blob).toBe('first');
      expect((await h.repos.saves.get(accountId))?.blob).toBe('first');
    });

    it('LinkCodeRepo: two spends of one code give one success', async () => {
      const h = await make();
      const { accountId, codeHash } = await addAccount(h, 'a');
      expect(await h.repos.linkCodes.spend(codeHash, NOW + 1)).toEqual({ accountId });
      expect(await h.repos.linkCodes.spend(codeHash, NOW + 2)).toBeNull();
    });

    it('LinkCodeRepo: valid at expiresAtMs - 1, refused at expiresAtMs', async () => {
      const h = await make();
      const a = await addAccount(h, 'a');
      const b = await addAccount(h, 'b');
      const expires = NOW + 600_000;
      expect(await h.repos.linkCodes.spend(a.codeHash, expires - 1)).toEqual({ accountId: a.accountId });
      expect(await h.repos.linkCodes.spend(b.codeHash, expires)).toBeNull();
    });

    it('LinkCodeRepo: endUnused ends the earlier unused code', async () => {
      const h = await make();
      const { accountId, codeHash } = await addAccount(h, 'a');
      expect(await h.repos.linkCodes.endUnused(accountId, NOW + 1)).toBe(1);
      expect(await h.repos.linkCodes.spend(codeHash, NOW + 2)).toBeNull();
    });

    it('UnitOfWork: a failure inside run rolls back every repository write', async () => {
      const h = await make();
      const accountId = randomUUID();
      await expect(
        h.uow.run(async (r) => {
          await r.accounts.insert({ id: accountId, createdAtMs: NOW });
          await r.credentials.insert({ id: randomUUID(), accountId, tokenHash: 'h', createdAtMs: NOW, lastSeenAtMs: NOW });
          await r.saves.insertFirst(accountId, write('x'));
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await h.repos.accounts.get(accountId)).toBeNull();
      expect(await h.repos.saves.get(accountId)).toBeNull();
      expect(await h.repos.credentials.countForAccount(accountId)).toBe(0);

      // and a successful run commits
      await h.uow.run((r) => r.accounts.insert({ id: accountId, createdAtMs: NOW }));
      expect(await h.repos.accounts.get(accountId)).not.toBeNull();
    });

    it('hard delete: the account id is found nowhere afterwards; the other account is untouched', async () => {
      const h = await make();
      const a = await addAccount(h, 'a');
      const b = await addAccount(h, 'b');

      // Positive control: the scan can see the id in all 4 tables before the delete.
      expect(h.tablesHolding(a.accountId).sort()).toEqual(['accounts', 'device_credentials', 'link_codes', 'saves']);

      await h.uow.run((r) => r.accounts.deleteAccount(a.accountId));

      expect(h.tablesHolding(a.accountId)).toEqual([]);
      expect(h.tablesHolding(a.tokenHash)).toEqual([]);
      expect(h.tablesHolding(a.codeHash)).toEqual([]);
      expect(await h.repos.credentials.findByTokenHash(a.tokenHash)).toBeNull();

      expect(h.tablesHolding(b.accountId).sort()).toEqual(['accounts', 'device_credentials', 'link_codes', 'saves']);
      expect((await h.repos.saves.get(b.accountId))?.blob).toBe('blob-b');
      expect(await h.repos.credentials.findByTokenHash(b.tokenHash)).not.toBeNull();
    });
  });
}
