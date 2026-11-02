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
const ACCOUNT_TABLES = ['accounts', 'apple_identities', 'device_credentials', 'link_codes', 'profiles', 'saves'];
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
    const subHash = `subhash-${tag}-${randomUUID()}`;
    const displayName = `name-${tag}-${randomUUID()}`;
    await h.repos.profiles.insertNew(accountId, NOW);
    await h.repos.profiles.setName(accountId, displayName, NOW);
    await h.repos.appleIdentities.insert({ accountId, subHash, linkedAtMs: NOW });
    return { accountId, tokenHash, codeHash, subHash, displayName };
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
          await r.profiles.insertNew(accountId, NOW);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await h.repos.accounts.get(accountId)).toBeNull();
      expect(await h.repos.saves.get(accountId)).toBeNull();
      expect(await h.repos.profiles.get(accountId)).toBeNull();
      expect(await h.repos.credentials.countForAccount(accountId)).toBe(0);

      // and a successful run commits
      await h.uow.run((r) => r.accounts.insert({ id: accountId, createdAtMs: NOW }));
      expect(await h.repos.accounts.get(accountId)).not.toBeNull();
    });

    it('ProfileRepo: numbers rise by one and a deleted number is not reused', async () => {
      const h = await make();
      const a = await addAccount(h, 'a');
      const b = await addAccount(h, 'b');
      const pa = (await h.repos.profiles.get(a.accountId))!;
      const pb = (await h.repos.profiles.get(b.accountId))!;
      expect(pb.playerNumber).toBe(pa.playerNumber + 1);
      await h.uow.run((r) => r.accounts.deleteAccount(b.accountId));
      const c = await addAccount(h, 'c');
      expect((await h.repos.profiles.get(c.accountId))!.playerNumber).toBe(pb.playerNumber + 1);
      expect(await h.repos.profiles.setName(randomUUID(), 'x', NOW)).toBeNull();
    });

    it('AppleIdentityRepo: a clash on the sub hash or on the account gives ok:false, never a throw', async () => {
      const h = await make();
      const a = await addAccount(h, 'a');
      const b = await addAccount(h, 'b');
      expect(await h.repos.appleIdentities.insert({ accountId: b.accountId, subHash: a.subHash, linkedAtMs: NOW })).toEqual({ ok: false });
      expect(await h.repos.appleIdentities.insert({ accountId: a.accountId, subHash: 'other-hash', linkedAtMs: NOW })).toEqual({ ok: false });
      expect((await h.repos.appleIdentities.findBySubHash(a.subHash))?.accountId).toBe(a.accountId);
      expect((await h.repos.appleIdentities.findByAccount(b.accountId))?.subHash).toBe(b.subHash);
    });

    it('hard delete: the account id is found nowhere afterwards; the other account is untouched', async () => {
      const h = await make();
      const a = await addAccount(h, 'a');
      const b = await addAccount(h, 'b');

      // Positive control: the scan can see the id in all 6 tables before the delete.
      expect(h.tablesHolding(a.accountId).sort()).toEqual(ACCOUNT_TABLES);
      expect(h.tablesHolding(a.subHash)).toEqual(['apple_identities']);
      expect(h.tablesHolding(a.displayName)).toEqual(['profiles']);

      await h.uow.run((r) => r.accounts.deleteAccount(a.accountId));

      expect(h.tablesHolding(a.accountId)).toEqual([]);
      expect(h.tablesHolding(a.tokenHash)).toEqual([]);
      expect(h.tablesHolding(a.codeHash)).toEqual([]);
      expect(h.tablesHolding(a.subHash)).toEqual([]);
      expect(h.tablesHolding(a.displayName)).toEqual([]);
      expect(await h.repos.credentials.findByTokenHash(a.tokenHash)).toBeNull();

      expect(h.tablesHolding(b.accountId).sort()).toEqual(ACCOUNT_TABLES);
      expect(h.tablesHolding(b.subHash)).toEqual(['apple_identities']);
      expect(await h.repos.profiles.get(b.accountId)).toMatchObject({ displayName: b.displayName });
      expect((await h.repos.saves.get(b.accountId))?.blob).toBe('blob-b');
      expect(await h.repos.credentials.findByTokenHash(b.tokenHash)).not.toBeNull();
    });
  });
}
