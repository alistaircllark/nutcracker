// Smoke test: ONE live 1Password seal → resolve → purge in the Nutcracker Demo vault: 4 requests (vault lookup,
// create, read, delete) of which 2 are writes, plus the SDK's own sign-in.
// Prints only whether the value round-tripped. Run: op run --environment <id> -- npm run smoke:vault
import { randomBytes } from "node:crypto";
import { createOnePasswordVault } from "../layer/vault/onepassword";

const vault = createOnePasswordVault();
const runId = `smoke_${randomBytes(4).toString("hex")}`;
const value = `nc-smoke-${randomBytes(12).toString("hex")}`; // synthetic, never printed
try {
  const { itemId } = await vault.seal(value, { kind: "other", label: "Smoke test", runId });
  const match = (await vault.resolve(itemId)) === value;
  const purged = await vault.purge(runId);
  console.log(JSON.stringify({ status: match && purged === 1 ? "ok" : "failed", match, purged }));
  if (!match || purged !== 1) process.exit(1);
} catch (e) {
  const cause = e instanceof Error && typeof e.cause === "string" ? e.cause : undefined;
  console.log(JSON.stringify({ status: "failed", error: e instanceof Error ? e.message : "error", cause }));
  await vault.purge(runId).catch(() => undefined);
  process.exit(1);
}
