// vault@1 live adapter, offline: a fake SDK client stands in for 1Password. Proves idempotent seal, the write
// budget, labelled titles (never the value) and tags, purge (tracked and by tag), fail-closed resolve, and value-free errors.
// Writes are serialized for every seal path, including api@9's personal-info seals.
import { describe, expect, it } from "vitest";
import { createOnePasswordVault, type OpClient, purgeAllTagged, runTag, TAG, WriteBudgetError } from "../layer/vault/onepassword";
import { VaultError } from "../layer/vault/types";

type Item = { id: string; title: string; notes: string; tags: string[]; vaultId: string };

function fakeClient(opts: { failCreate?: boolean; vaults?: { id: string; title: string }[]; slowCreate?: boolean } = {}) {
  const items = new Map<string, Item>();
  const calls = { create: 0, get: 0, delete: 0, list: 0, vaults: 0 };
  let n = 0;
  let inFlight = false;
  const client: OpClient = {
    vaults: { list: async () => { calls.vaults++; return opts.vaults ?? [{ id: "v_demo", title: "Nutcracker Demo" }, { id: "v_other", title: "Personal" }]; } },
    items: {
      async create(p) {
        calls.create++;
        if (opts.slowCreate) {
          if (inFlight) throw new Error("concurrent create"); // the live 1Password failure: two creates at once
          inFlight = true;
          await new Promise((r) => setTimeout(r, 5));
          inFlight = false;
        }
        if (opts.failCreate) throw new Error(`create failed for note ${p.notes}`); // a hostile error that echoes the value
        const id = `item_${++n}`;
        items.set(id, { id, title: p.title, notes: p.notes ?? "", tags: p.tags ?? [], vaultId: p.vaultId });
        return { id };
      },
      async get(vaultId, id) { calls.get++; const it = items.get(id); if (!it || it.vaultId !== vaultId) throw new Error("not found"); return { notes: it.notes }; },
      async delete(_v, id) { calls.delete++; items.delete(id); },
      async list(vaultId) { calls.list++; return [...items.values()].filter((i) => i.vaultId === vaultId); },
    },
  };
  return { client, items, calls };
}

const meta = { kind: "token" as const, label: "Deploy token", runId: "scan_a" };

describe("1Password vault adapter (offline)", () => {
  it("writes one item at a time when a scan seals several secrets concurrently", async () => {
    const f = fakeClient({ slowCreate: true });
    const v = createOnePasswordVault({ client: async () => f.client });
    const refs = await Promise.all(["synthetic-a-111", "synthetic-b-222", "synthetic-c-333"].map((x) => v.seal(x, meta)));
    expect(new Set(refs.map((r) => r.itemId)).size).toBe(3);
    expect(f.calls.create).toBe(3);
  });

  it("seals one Secure Note in the demo vault, titled with its label and kind, and resolves it", async () => {
    const f = fakeClient();
    const v = createOnePasswordVault({ client: async () => f.client });
    const { itemId } = await v.seal("synthetic-secret-1", meta);
    const item = f.items.get(itemId)!;
    expect(item.vaultId).toBe("v_demo");
    expect(item.title).toMatch(/^Deploy token \(token\) · nc-[0-9a-f]{12}$/);
    expect(item.title).not.toContain("synthetic-secret-1");
    expect(item.tags).toEqual([TAG, runTag("scan_a")]);
    expect(await v.resolve(itemId)).toBe("synthetic-secret-1");
    expect(f.calls.vaults).toBe(1); // vault id looked up once and cached
  });

  it("never puts the value in the title: a label that carries it is replaced by the kind", async () => {
    const f = fakeClient();
    const v = createOnePasswordVault({ client: async () => f.client });
    const leaky = await v.seal("snowglobe42fixture", { kind: "password", label: "wifi is snowglobe42fixture", runId: "scan_b" });
    expect(f.items.get(leaky.itemId)!.title).toMatch(/^password · nc-[0-9a-f]{12}$/);
    const same = await v.seal("reindeer-42", { kind: "password", label: "reindeer-42", runId: "scan_b" });
    expect(f.items.get(same.itemId)!.title).toMatch(/^password · nc-[0-9a-f]{12}$/);
    const part = await v.seal("reindeer-42-long-value", { kind: "password", label: "reindeer-42", runId: "scan_b" });
    expect(f.items.get(part.itemId)!.title).toMatch(/^password · nc-[0-9a-f]{12}$/);
    for (const it of f.items.values()) expect(it.title).not.toContain(it.notes);
  });

  it("is idempotent per value: a retry, a concurrent seal or another run makes one item", async () => {
    const f = fakeClient();
    const v = createOnePasswordVault({ client: async () => f.client });
    const [a, b] = await Promise.all([v.seal("same", meta), v.seal("same", meta)]);
    const c = await v.seal("same", meta);
    expect(a).toEqual(b);
    expect(c).toEqual(a);
    expect(f.calls.create).toBe(1);
    await v.seal("same", { ...meta, runId: "scan_b" }); // the same value in another run reuses the item
    expect(f.calls.create).toBe(1);
  });

  it("refuses writes past the hourly budget, and frees them after an hour", async () => {
    let t = 1_000_000;
    const f = fakeClient();
    const v = createOnePasswordVault({ client: async () => f.client, writeBudgetPerHour: 3, now: () => t });
    for (const s of ["a", "b", "c"]) await v.seal(s, meta);
    const err = await v.seal("d", meta).catch((e) => e);
    expect(err).toBeInstanceOf(WriteBudgetError);
    expect(err).toBeInstanceOf(VaultError);
    expect(err.message).toMatch(/write budget/);
    expect(f.calls.create).toBe(3);
    t += 3_600_001;
    await v.seal("d", meta);
    expect(v.writesThisHour()).toBe(1);
  });

  it("purges the run's tracked items, and falls back to the run tag when nothing is tracked", async () => {
    const f = fakeClient();
    const v = createOnePasswordVault({ client: async () => f.client });
    await v.seal("a", meta);
    await v.seal("b", meta);
    const { itemId: keep } = await v.seal("c", { ...meta, runId: "scan_b" });
    expect(await v.purge("scan_a")).toBe(2);
    expect([...f.items.keys()]).toEqual([keep]);

    const fresh = createOnePasswordVault({ client: async () => f.client }); // e.g. after a restart
    expect(await fresh.purge("scan_b")).toBe(1);
    expect(f.items.size).toBe(0);
  });

  it("resolves only items it sealed, failing closed on a forged or purged itemId", async () => {
    const f = fakeClient();
    const v = createOnePasswordVault({ client: async () => f.client });
    f.items.set("planted", { id: "planted", title: "t", notes: "someone else's", tags: [], vaultId: "v_demo" });
    await expect(v.resolve("planted")).rejects.toBeInstanceOf(VaultError);
    expect(f.calls.get).toBe(0);
    const { itemId } = await v.seal("x", meta);
    await v.purge("scan_a");
    await expect(v.resolve(itemId)).rejects.toBeInstanceOf(VaultError);
  });

  it("wraps SDK errors in VaultError without the value, and lets a failed seal be retried", async () => {
    const f = fakeClient({ failCreate: true });
    const v = createOnePasswordVault({ client: async () => f.client });
    const err = await v.seal("synthetic-secret-2", meta).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(`${err.message} ${String(err.cause)}`).not.toContain("synthetic-secret-2");
    await v.seal("synthetic-secret-2", meta).catch(() => undefined);
    expect(f.calls.create).toBe(2); // not cached as a success
  });

  it("names a missing vault clearly", async () => {
    const f = fakeClient({ vaults: [{ id: "p", title: "Personal" }] });
    const err = await createOnePasswordVault({ client: async () => f.client }).seal("x", meta).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(String(err.cause)).toMatch(/Nutcracker Demo.*not found/);
  });

  it("vault:purge deletes only nutcracker-tagged items", async () => {
    const f = fakeClient();
    const v = createOnePasswordVault({ client: async () => f.client });
    await v.seal("a", meta);
    f.items.set("mine", { id: "mine", title: "t", notes: "n", tags: ["personal"], vaultId: "v_demo" });
    expect(await purgeAllTagged(f.client)).toEqual({ deleted: 1, remaining: 0 });
    expect([...f.items.keys()]).toEqual(["mine"]);
  });
});
