// vault@1 live adapter: one Secure Note per secret in the custom `Nutcracker Demo` vault, through a 1Password
// service account (OP_SERVICE_ACCOUNT_TOKEN from `op run`). Errors throw VaultError and never carry a value.
//
// Limits it respects: the token allows 100 writes an hour, so this adapter refuses past a budget (default 90
// creates + deletes in a rolling hour) instead of failing mid-demo. It resolves only items it sealed itself in
// this process, so a forged itemId can't read arbitrary vault items.
import { createHmac, randomBytes } from "node:crypto";
import { type SealMeta, type Vault, VaultError } from "./types";

export const VAULT_NAME = "Nutcracker Demo";
export const TAG = "nutcracker";
export const runTag = (runId: string) => `nc_${runId}`;

/** The slice of the 1Password SDK client this adapter uses; tests inject a fake. */
export type OpClient = {
  vaults: { list(): Promise<{ id: string; title: string }[]> };
  items: {
    create(p: { category: never; vaultId: string; title: string; notes?: string; tags?: string[] }): Promise<{ id: string }>;
    get(vaultId: string, itemId: string): Promise<{ notes: string }>;
    delete(vaultId: string, itemId: string): Promise<void>;
    list(vaultId: string): Promise<{ id: string; tags: string[] }[]>;
  };
};

export type OnePasswordVaultOpts = {
  client?: () => Promise<OpClient>;
  vaultName?: string;
  writeBudgetPerHour?: number;
  now?: () => number;
};

export class WriteBudgetError extends VaultError {
  constructor() {
    super("seal");
    this.message = "vault write budget reached (1Password allows 100 writes/hour per token); wait or purge less often";
  }
}

const SECURE_NOTE = "SecureNote" as never; // ItemCategory.SecureNote; the string enum value, without importing the WASM core in tests

/** Builds the real SDK client from the environment. Imported lazily so fixture runs never load the SDK. */
export async function sdkClient(): Promise<OpClient> {
  const token = process.env.OP_SERVICE_ACCOUNT_TOKEN;
  if (!token) throw new SafeError("OP_SERVICE_ACCOUNT_TOKEN is not set: run under `op run --environment <id> --`");
  const { createClient } = await import("@1password/sdk");
  const c = await createClient({ auth: token, integrationName: "nutcracker", integrationVersion: "1.0.0" });
  return c as unknown as OpClient;
}

export function createOnePasswordVault(opts: OnePasswordVaultOpts = {}): Vault & { writesThisHour(): number } {
  const vaultName = opts.vaultName ?? VAULT_NAME;
  const budget = opts.writeBudgetPerHour ?? 90;
  const now = opts.now ?? Date.now;
  const hmacKey = randomBytes(32);
  let clientP: Promise<OpClient> | undefined;
  let vaultIdP: Promise<string> | undefined;
  const writes: number[] = [];
  const sealedBy = new Map<string, Promise<{ itemId: string }>>(); // `${runId}:${hmac(value)}` → item
  const runItems = new Map<string, Set<string>>(); // runId → itemIds created here
  const known = new Set<string>(); // itemIds this process may resolve

  const client = () => (clientP ??= (opts.client ?? sdkClient)().catch((e) => { clientP = undefined; throw e; }));
  const vaultId = () =>
    (vaultIdP ??= (async () => {
      const vaults = await (await client()).vaults.list();
      const v = vaults.find((x) => x.title === vaultName);
      if (!v) throw new SafeError(`vault "${vaultName}" not found or not shared with this service account`);
      return v.id;
    })().catch((e) => { vaultIdP = undefined; throw e; }));

  function spendWrite() {
    const t = now();
    while (writes.length && writes[0] <= t - 3_600_000) writes.shift();
    if (writes.length >= budget) throw new WriteBudgetError();
    writes.push(t);
  }

  async function seal(value: string, meta: SealMeta): Promise<{ itemId: string }> {
    const key = `${meta.runId}:${createHmac("sha256", hmacKey).update(value).digest("base64")}`;
    const existing = sealedBy.get(key);
    if (existing) return existing;
    const p = (async () => {
      try {
        const [c, vid] = [await client(), await vaultId()];
        spendWrite();
        const item = await c.items.create({
          category: SECURE_NOTE,
          vaultId: vid,
          title: `nc-${randomBytes(6).toString("hex")}`, // opaque: no kind, label or value in the title
          notes: value,
          tags: [TAG, runTag(meta.runId)],
        });
        if (!item?.id) throw new SafeError("create returned no item id");
        known.add(item.id);
        let set = runItems.get(meta.runId);
        if (!set) runItems.set(meta.runId, (set = new Set()));
        set.add(item.id);
        return { itemId: item.id };
      } catch (e) {
        sealedBy.delete(key); // a failed seal may be retried
        if (e instanceof VaultError) throw e;
        throw new VaultError("seal", scrubCause(e));
      }
    })();
    sealedBy.set(key, p);
    return p;
  }

  async function resolve(itemId: string): Promise<string> {
    if (!known.has(itemId)) throw new VaultError("resolve"); // fail closed: only items this process sealed
    try {
      const item = await (await client()).items.get(await vaultId(), itemId);
      if (typeof item?.notes !== "string") throw new SafeError("item has no note");
      return item.notes;
    } catch (e) {
      throw new VaultError("resolve", scrubCause(e));
    }
  }

  async function purge(runId: string): Promise<number> {
    try {
      const c = await client();
      const vid = await vaultId();
      const ids = new Set(runItems.get(runId) ?? []);
      if (!ids.size) {
        // Nothing tracked (e.g. after a restart): fall back to the run's tag.
        for (const o of await c.items.list(vid)) if (o.tags?.includes(runTag(runId))) ids.add(o.id);
      }
      let n = 0;
      for (const id of ids) {
        spendWrite();
        await c.items.delete(vid, id);
        known.delete(id);
        n++;
      }
      runItems.delete(runId);
      for (const k of [...sealedBy.keys()]) if (k.startsWith(`${runId}:`)) sealedBy.delete(k);
      return n;
    } catch (e) {
      if (e instanceof VaultError) throw e;
      throw new VaultError("purge", scrubCause(e));
    }
  }

  return { seal, resolve, purge, writesThisHour: () => writes.filter((t) => t > now() - 3_600_000).length };
}

/** Deletes every nutcracker-tagged item in the demo vault (rehearsal cleanup). Returns how many. */
export async function purgeAllTagged(c: OpClient, vaultName = VAULT_NAME): Promise<number> {
  const v = (await c.vaults.list()).find((x) => x.title === vaultName);
  if (!v) throw new Error(`vault "${vaultName}" not found`);
  let n = 0;
  for (const o of await c.items.list(v.id)) {
    if (o.tags?.includes(TAG)) { await c.items.delete(v.id, o.id); n++; }
  }
  return n;
}

/** Errors this adapter writes itself: their messages are safe to keep (no values, no payloads). */
class SafeError extends Error {}

/** SDK errors come from the WASM core; keep only their class name. Keep our own messages. */
function scrubCause(e: unknown): string {
  if (e instanceof SafeError) return e.message;
  if (e instanceof Error) return e.name;
  return "error";
}
