// vault@2: server → 1Password. One vault item per secret. Errors throw; the layer never falls back to plaintext.
// vault@2 adds resolveReference: an op:// secret reference to an item that already lives in the demo vault.
import type { SecretKind } from "shared/schema";

export type SealMeta = { kind: SecretKind; label: string; runId: string };

export interface Vault {
  seal(value: string, meta: SealMeta): Promise<{ itemId: string }>;
  resolve(itemId: string): Promise<string>;
  /** vault@2: resolves an `op://Nutcracker Demo/<item>/<field>` reference. Rejects any other vault before a request. */
  resolveReference(ref: string): Promise<string>;
  /** Deletes every item sealed under this runId; returns how many. */
  purge(runId: string): Promise<number>;
}

export class VaultError extends Error {
  constructor(op: "seal" | "resolve" | "purge", cause?: unknown) {
    // The message never carries a value: only which operation failed.
    super(`vault ${op} failed`, { cause });
    this.name = "VaultError";
  }
}

/** The vault refused a write to stay under the token's hourly limit. Distinct from "vault unavailable". */
export class WriteBudgetError extends VaultError {
  constructor(readonly used: number, readonly budget: number) {
    super("seal");
    this.name = "WriteBudgetError";
    this.message = `1Password write budget reached (${used}/${budget} this hour; the token allows 100): wait, or purge less often`;
  }
}
