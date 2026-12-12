// Fixture vault: in-memory, for tests and dev. Counts operations so tests can prove "0 vault reads", and can be
// told to fail so the "vault unavailable" path is testable.
import { randomUUID } from "node:crypto";
import { type SealMeta, type Vault, VaultError } from "./types";

export type FixtureVault = Vault & {
  ops: { seal: number; resolve: number; purge: number };
  reads: string[]; // itemIds resolved, in order
  items: Map<string, { value: string } & SealMeta>;
  fail: { seal: boolean; resolve: boolean };
};

export function createFixtureVault(): FixtureVault {
  const items = new Map<string, { value: string } & SealMeta>();
  const v: FixtureVault = {
    ops: { seal: 0, resolve: 0, purge: 0 },
    reads: [],
    items,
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
    async purge(runId) {
      v.ops.purge++;
      let n = 0;
      for (const [id, item] of items) if (item.runId === runId) { items.delete(id); n++; }
      return n;
    },
  };
  return v;
}
