// Fixture vault: in-memory, for tests and dev. Counts operations so tests can prove "0 vault reads", and can be
// told to fail so the "vault unavailable" path is testable.
import { randomUUID } from "node:crypto";
import { DEPLOY_KEY, opRefProblem, syntheticDeployKey } from "./opref";
import { type SealMeta, type Vault, VaultError } from "./types";

export type FixtureVault = Vault & {
  ops: { seal: number; resolve: number; purge: number };
  reads: string[]; // itemIds (and op:// references) resolved, in order
  /** vault@2: items that already live in the vault, by op:// reference (synthetic values; the seeded deploy key by default). */
  opItems: Map<string, string>;
  items: Map<string, { value: string } & SealMeta>;
  fail: { seal: boolean; resolve: boolean };
};

export function createFixtureVault(opts: { opItems?: Record<string, string> } = {}): FixtureVault {
  const items = new Map<string, { value: string } & SealMeta>();
  const v: FixtureVault = {
    ops: { seal: 0, resolve: 0, purge: 0 },
    reads: [],
    items,
    opItems: new Map(Object.entries(opts.opItems ?? { [DEPLOY_KEY.ref]: syntheticDeployKey() })),
    fail: { seal: false, resolve: false },
    async seal(value, meta) {
      v.ops.seal++;
      if (v.fail.seal) throw new VaultError("seal");
      const itemId = `fx_${randomUUID().replace(/-/g, "").slice(0, 26)}`;
      items.set(itemId, { value, ...meta });
      return { itemId };
    },
    async resolve(itemId) {
      v.ops.resolve++;
      v.reads.push(itemId);
      if (v.fail.resolve) throw new VaultError("resolve");
      const item = items.get(itemId);
      if (!item) throw new VaultError("resolve");
      return item.value;
    },
    async resolveReference(ref) {
      if (opRefProblem(ref)) throw new VaultError("resolve"); // another vault: no read at all
      v.ops.resolve++;
      v.reads.push(ref);
      if (v.fail.resolve) throw new VaultError("resolve");
      const value = v.opItems.get(ref);
      if (value === undefined) throw new VaultError("resolve");
      return value;
    },
    // Only items sealed under runId; the seeded op:// items are never purged (as SEED_TAG keeps them live).
    async purge(runId) {
      v.ops.purge++;
      let n = 0;
      for (const [id, item] of items) if (item.runId === runId) { items.delete(id); n++; }
      return n;
    },
  };
  return v;
}
