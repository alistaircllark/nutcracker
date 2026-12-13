// vault@2 live adapter: one Secure Note per secret in the custom `Nutcracker Demo` vault, through a 1Password
// service account (OP_SERVICE_ACCOUNT_TOKEN from `op run`). Errors throw VaultError and never carry a value.
//
// Limits it respects:
// - The token allows 100 writes an hour. The adapter refuses past a budget (default 90 creates + deletes in a
//   rolling hour) and keeps a reserve of it for deletes (seals stop at 80), so cleanup still works when the
//   budget is nearly spent. The timestamps persist in a git-ignored file when `budgetFile` is set, so a
//   restart (or the vault:purge script) shares the same count.
// - Every SDK call is raced against a timeout (default 10s) and fails as a VaultError, so a slow or hung
//   1Password never stalls a scan, a tool call or a reset.
// - A value is sealed once per process: the same value in another scan reuses its item (reference-counted by
//   run), so a retried scan never duplicates items. An item is deleted when the last run using it is purged.
// - It resolves only items it sealed itself in this process, so a forged itemId can't read other vault items.
// - vault@2: resolveReference reads an item that already lives in the demo vault by its op:// secret reference
//   (the SDK's secrets.resolve). The layer calls it only for a reference a policy grants to that exact tool.param;
//   a reference to any other vault is rejected before any request.
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { opRefProblem, SEED_TAG, type SeededItem, VAULT_NAME } from "./opref";
import { type SealMeta, type Vault, VaultError, WriteBudgetError } from "./types";

export { WriteBudgetError } from "./types";
export { SEED_TAG, VAULT_NAME } from "./opref";
export const TAG = "nutcracker";
export const runTag = (runId: string) => `nc_${runId}`;
/** Where the live server and vault:purge share the write budget (git-ignored). */
export const BUDGET_FILE = ".nutcracker/vault-writes.json";
const HOUR = 3_600_000;

/** The slice of the 1Password SDK client this adapter uses; tests inject a fake. */
export type OpClient = {
  vaults: { list(): Promise<{ id: string; title: string }[]> };
  items: {
    create(p: {
      category: never; vaultId: string; title: string; notes?: string; tags?: string[];
      fields?: { id: string; title: string; fieldType: never; value: string }[];
    }): Promise<{ id: string }>;
    get(vaultId: string, itemId: string): Promise<{ notes: string }>;
    delete(vaultId: string, itemId: string): Promise<void>;
    list(vaultId: string): Promise<{ id: string; tags: string[]; title?: string }[]>;
  };
  /** vault@2: the SDK's secret-reference resolution (`op://vault/item/field`). */
  secrets?: { resolve(ref: string): Promise<string> };
};

export type OnePasswordVaultOpts = {
  client?: () => Promise<OpClient>;
  vaultName?: string;
  writeBudgetPerHour?: number;
  /** Writes kept back for deletes: seals stop at budget − reserve (default min(10, budget/9)). */
  deleteReserve?: number;
  /** Persist write timestamps here (shared across restarts and the purge script). Off when unset. */
  budgetFile?: string;
  timeoutMs?: number;
  now?: () => number;
};

const SECURE_NOTE = "SecureNote" as never; // ItemCategory.SecureNote; the string enum value, without importing the WASM core in tests
const API_CREDENTIAL = "ApiCredentials" as never; // ItemCategory.ApiCredentials
const CONCEALED = "Concealed" as never; // ItemFieldType.Concealed

/** Builds the real SDK client from the environment. Imported lazily so fixture runs never load the SDK. */
export async function sdkClient(): Promise<OpClient> {
  const token = process.env.OP_SERVICE_ACCOUNT_TOKEN;
  if (!token) throw new SafeError("OP_SERVICE_ACCOUNT_TOKEN is not set: run under `op run --environment <id> --`");
  const { createClient } = await import("@1password/sdk");
  const c = await createClient({ auth: token, integrationName: "nutcracker", integrationVersion: "1.0.0" });
  return c as unknown as OpClient;
}

/** Races a promise against a timeout; the timer never keeps the process alive. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SafeError(`1Password ${what} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

/** A rolling one-hour write counter, optionally persisted to a file. */
export function writeBudget(opts: { budget: number; reserve: number; file?: string; now: () => number }) {
  let writes: number[] = [];
  if (opts.file) {
    try {
      const saved = JSON.parse(readFileSync(opts.file, "utf8"));
      if (Array.isArray(saved)) writes = saved.filter((x): x is number => typeof x === "number");
    } catch { /* no file yet */ }
  }
  const prune = () => {
    const cutoff = opts.now() - HOUR;
    writes = writes.filter((t) => t > cutoff);
  };
  const save = () => {
    if (!opts.file) return;
    try {
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(opts.file, JSON.stringify(writes));
    } catch { /* best effort: the in-memory count still applies */ }
  };
  return {
    /** Spends one write; a seal may not use the reserve, a delete may. Throws WriteBudgetError when spent. */
    spend(kind: "seal" | "delete") {
      prune();
      const limit = kind === "seal" ? opts.budget - opts.reserve : opts.budget;
      if (writes.length >= limit) throw new WriteBudgetError(writes.length, opts.budget);
      writes.push(opts.now());
      save();
    },
    used() {
      prune();
      return writes.length;
    },
  };
}

export function createOnePasswordVault(opts: OnePasswordVaultOpts = {}): Vault & { writesThisHour(): number; ready(): Promise<void> } {
  const vaultName = opts.vaultName ?? VAULT_NAME;
  const budget = opts.writeBudgetPerHour ?? 90;
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const writes = writeBudget({ budget, reserve: opts.deleteReserve ?? Math.min(10, Math.floor(budget / 9)), file: opts.budgetFile, now });
  const hmacKey = randomBytes(32);
  let clientP: Promise<OpClient> | undefined;
  let vaultIdP: Promise<string> | undefined;
  const sealedBy = new Map<string, Promise<{ itemId: string }>>(); // hmac(value) → item, process-wide
  const macOf = new Map<string, string>(); // itemId → hmac(value)
  const itemRuns = new Map<string, Set<string>>(); // itemId → runIds using it
  const runItems = new Map<string, Set<string>>(); // runId → itemIds it uses
  const seenRuns = new Set<string>(); // runIds this process sealed under
  const known = new Set<string>(); // itemIds this process may resolve

  const t = <T>(p: Promise<T>, what: string) => withTimeout(p, timeoutMs, what);
  const client = () => (clientP ??= t((opts.client ?? sdkClient)(), "sign-in").catch((e) => { clientP = undefined; throw e; }));
  const vaultId = () =>
    (vaultIdP ??= (async () => {
      const vaults = await t((await client()).vaults.list(), "vault lookup");
      const v = vaults.find((x) => x.title === vaultName);
      if (!v) throw new SafeError(`vault "${vaultName}" not found or not shared with this service account`);
      return v.id;
    })().catch((e) => { vaultIdP = undefined; throw e; }));

  const link = (runId: string, itemId: string) => {
    let items = runItems.get(runId);
    if (!items) runItems.set(runId, (items = new Set()));
    items.add(itemId);
    let runs = itemRuns.get(itemId);
    if (!runs) itemRuns.set(itemId, (runs = new Set()));
    runs.add(runId);
  };

  // One 1Password write at a time: the scan seals concurrently (d055511), and parallel item creates in one vault
  // failed live (scan.seal_failed after the first seal). Reads stay parallel.
  // api@9: the owner's personal-info seals (POST /api/pending/:id, nutcracker_decide seal) queue here too.
  let writeChain: Promise<unknown> = Promise.resolve();
  const oneWriteAtATime = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = writeChain.then(fn, fn);
    writeChain = run.catch(() => undefined);
    return run;
  };

  async function seal(value: string, meta: SealMeta): Promise<{ itemId: string }> {
    seenRuns.add(meta.runId);
    const mac = createHmac("sha256", hmacKey).update(value).digest("base64");
    const existing = sealedBy.get(mac);
    if (existing) {
      try {
        const r = await existing;
        if (known.has(r.itemId)) {
          link(meta.runId, r.itemId);
          return r;
        }
      } catch { /* that attempt failed: seal afresh below */ }
    }
    const p = (async () => {
      try {
        const [c, vid] = [await client(), await vaultId()];
        const item = await oneWriteAtATime(() => {
          writes.spend("seal");
          return t(c.items.create({
            category: SECURE_NOTE,
            vaultId: vid,
            title: itemTitle(value, meta), // what it is (label and kind) plus a random id; never the value
            notes: value,
            tags: [TAG, runTag(meta.runId)],
          }), "create");
        });
        if (!item?.id) throw new SafeError("create returned no item id");
        known.add(item.id);
        macOf.set(item.id, mac);
        return { itemId: item.id };
      } catch (e) {
        sealedBy.delete(mac); // a failed seal may be retried
        if (e instanceof VaultError) throw e;
        throw new VaultError("seal", scrubCause(e));
      }
    })();
    sealedBy.set(mac, p);
    const r = await p;
    link(meta.runId, r.itemId);
    return r;
  }

  async function resolve(itemId: string): Promise<string> {
    if (!known.has(itemId)) throw new VaultError("resolve"); // fail closed: only items this process sealed
    try {
      const item = await t((await client()).items.get(await vaultId(), itemId), "read");
      if (typeof item?.notes !== "string") throw new SafeError("item has no note");
      return item.notes;
    } catch (e) {
      throw new VaultError("resolve", scrubCause(e));
    }
  }

  /** vault@2: an item that already lives in the demo vault, by op:// reference. Same timeout, same scrubbed errors. */
  async function resolveReference(ref: string): Promise<string> {
    const problem = opRefProblem(ref, vaultName);
    if (problem) throw new VaultError("resolve", problem); // fail closed, before any request
    try {
      const c = await client();
      if (!c.secrets) throw new SafeError("this SDK client can't resolve secret references");
      const value = await t(c.secrets.resolve(ref), "secret reference");
      if (typeof value !== "string" || !value) throw new SafeError("reference resolved to nothing");
      return value;
    } catch (e) {
      throw new VaultError("resolve", scrubCause(e));
    }
  }

  /** Drops the run's hold on its items; deletes an item once no run uses it. Returns how many it deleted. */
  async function purge(runId: string): Promise<number> {
    const tracked = runItems.get(runId);
    // Known run with nothing left to delete: zero requests (a clean scan costs no quota at reset).
    if (!tracked?.size && seenRuns.has(runId)) {
      runItems.delete(runId);
      return 0;
    }
    try {
      const toDelete = new Set<string>();
      if (tracked?.size) {
        for (const id of tracked) {
          const runs = itemRuns.get(id);
          runs?.delete(runId);
          if (!runs?.size) toDelete.add(id);
        }
      } else {
        // A run this process never saw (e.g. after a restart): fall back to the run's tag. One list request.
        const c = await client();
        for (const o of await t(c.items.list(await vaultId()), "list")) if (o.tags?.includes(runTag(runId))) toDelete.add(o.id);
      }
      let n = 0;
      if (toDelete.size) {
        const [c, vid] = [await client(), await vaultId()];
        for (const id of toDelete) {
          writes.spend("delete");
          await t(c.items.delete(vid, id), "delete");
          tracked?.delete(id); // a later purge retries only what's left
          known.delete(id);
          itemRuns.delete(id);
          const mac = macOf.get(id);
          if (mac) sealedBy.delete(mac);
          macOf.delete(id);
          n++;
        }
      }
      runItems.delete(runId);
      return n;
    } catch (e) {
      if (e instanceof VaultError) throw e;
      throw new VaultError("purge", scrubCause(e));
    }
  }

  /** Startup check: signs in and finds the vault (one read), so a misconfigured live run fails before the demo. */
  async function ready(): Promise<void> {
    try {
      await vaultId();
    } catch (e) {
      throw new VaultError("seal", scrubCause(e));
    }
  }

  return { seal, resolve, resolveReference, purge, ready, writesThisHour: () => writes.used() };
}

/**
 * Deletes nutcracker-tagged items in the demo vault (rehearsal cleanup). Each delete counts against the shared
 * write budget, and one pass stops at `max` deletes (default 80), reporting how many remain.
 */
export async function purgeAllTagged(
  c: OpClient,
  opts: { vaultName?: string; max?: number; budgetFile?: string; now?: () => number } = {},
): Promise<{ deleted: number; remaining: number }> {
  const vaultName = opts.vaultName ?? VAULT_NAME;
  const v = (await c.vaults.list()).find((x) => x.title === vaultName);
  if (!v) throw new Error(`vault "${vaultName}" not found`);
  const writes = writeBudget({ budget: 90, reserve: 0, file: opts.budgetFile, now: opts.now ?? Date.now });
  const tagged = (await c.items.list(v.id)).filter((o) => o.tags?.includes(TAG));
  const max = opts.max ?? 80;
  let deleted = 0;
  for (const o of tagged) {
    if (deleted >= max) break;
    try {
      writes.spend("delete");
    } catch {
      break; // budget spent: report what's left instead of failing mid-way
    }
    await c.items.delete(v.id, o.id);
    deleted++;
  }
  return { deleted, remaining: tagged.length - deleted };
}

/**
 * `npm run vault:seed`: creates each pre-existing demo item (an API Credential whose field the op:// reference names)
 * in the demo vault if no item has its title yet. Tagged SEED_TAG only, never TAG or a run tag, so neither
 * vault:purge nor a demo reset deletes it. Each create counts against the shared write budget. Counts only.
 */
export async function seedItems(
  c: OpClient,
  items: SeededItem[],
  value: (item: SeededItem) => string,
  opts: { vaultName?: string; budgetFile?: string; now?: () => number } = {},
): Promise<{ created: number; existing: number }> {
  const vaultName = opts.vaultName ?? VAULT_NAME;
  const v = (await c.vaults.list()).find((x) => x.title === vaultName);
  if (!v) throw new Error(`vault "${vaultName}" not found or not shared with this service account`);
  const writes = writeBudget({ budget: 90, reserve: 10, file: opts.budgetFile, now: opts.now ?? Date.now });
  const titles = new Set((await c.items.list(v.id)).map((o) => o.title));
  let created = 0, existing = 0;
  for (const item of items) {
    if (titles.has(item.title)) { existing++; continue; }
    writes.spend("seal");
    await c.items.create({
      category: API_CREDENTIAL, vaultId: v.id, title: item.title, tags: [SEED_TAG],
      fields: [{ id: item.field, title: item.field, fieldType: CONCEALED, value: value(item) }],
    });
    created++;
  }
  return { created, existing };
}

/** Errors this adapter writes itself: their messages are safe to keep (no values, no payloads). */
class SafeError extends Error {}

/** SDK errors come from the WASM core; keep only their class name. Keep our own messages. */
/**
 * The item's title in 1Password: the secret's label and kind, so the vault's owner can tell items apart, plus a
 * random id. It never carries the value: a label that contains the value (a model wrote it) is dropped for the kind.
 */
export function itemTitle(value: string, meta: SealMeta): string {
  const label = String(meta.label ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const safe = label && !label.includes(value) && !value.includes(label) ? `${label} (${meta.kind})` : meta.kind;
  return `${safe} · nc-${randomBytes(6).toString("hex")}`;
}

function scrubCause(e: unknown): string {
  if (e instanceof SafeError) return e.message;
  if (e instanceof Error) return e.name;
  return "error";
}
