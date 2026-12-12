// vault@1: server → 1Password. One vault item per secret. Errors throw; the layer never falls back to plaintext.
import type { SecretKind } from "shared/schema";

export type SealMeta = { kind: SecretKind; label: string; runId: string };

export interface Vault {
  seal(value: string, meta: SealMeta): Promise<{ itemId: string }>;
  resolve(itemId: string): Promise<string>;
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
