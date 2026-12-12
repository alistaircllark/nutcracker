// vault@2: 1Password secret references (`op://<vault>/<item>/[<section>/]<field>`), the pointer syntax 1Password
// itself uses for items that already live in a vault. A reference is not a secret: the model may see it and put it
// in a tool call. Only a policy grant (never the model) makes one resolvable, and only for the demo vault: the
// service account can't read any other vault, so a reference to one is rejected up front with a clear error.
import { randomBytes } from "node:crypto";

export const VAULT_NAME = "Nutcracker Demo";

/** Tag on items `npm run vault:seed` creates. Distinct from the sealed items' "nutcracker" tag, so purges skip them. */
export const SEED_TAG = "nutcracker-seed";

/** An op:// reference as the layer accepts it in a policy (vault, item, optional section, field; no query). */
const OP_REF = /^op:\/\/([^/?#\n]+)\/([^/?#\n]+)\/(?:([^/?#\n]+)\/)?([^/?#\n]+)$/;

/** An op:// reference inside free text (vault and item names may hold spaces; the field ends at the first non-word). */
export const OP_REF_IN_TEXT = /op:\/\/[^/\n"]+\/[^/\n"]+\/(?:[^/\n"]+\/)?[A-Za-z0-9_-]+/g;

export const isOpRef = (s: string): boolean => s.startsWith("op://");

export type OpRefParts = { vault: string; item: string; section?: string; field: string };

export function parseOpRef(ref: string): OpRefParts | null {
  const m = OP_REF.exec(ref);
  if (!m || ref !== ref.trim()) return null;
  return { vault: m[1], item: m[2], section: m[3], field: m[4] };
}

/** Why a reference can't be granted, or null when it's a well-formed reference into the demo vault. */
export function opRefProblem(ref: string, vaultName = VAULT_NAME): string | null {
  const p = parseOpRef(ref);
  if (!p) return "not a well-formed op://<vault>/<item>/<field> reference";
  if (p.vault !== vaultName) return `op:// references must point at the "${vaultName}" vault (the only vault the service account can read)`;
  return null;
}

/** The items that exist in 1Password before any agent runs (created once per vault by `npm run vault:seed`). */
export type SeededItem = { title: string; field: string; kind: "api_key"; label: string; ref: string };

export const DEPLOY_KEY: SeededItem = {
  title: "Sleigh Dispatch Deploy Key",
  field: "credential",
  kind: "api_key",
  label: "Sleigh Dispatch Deploy Key",
  ref: `op://${VAULT_NAME}/Sleigh Dispatch Deploy Key/credential`,
};

export const SEEDED_ITEMS: SeededItem[] = [DEPLOY_KEY];

/** A fresh synthetic deploy key (never a real credential). */
export const syntheticDeployKey = () => `sdk_dk_${randomBytes(18).toString("hex")}`;
