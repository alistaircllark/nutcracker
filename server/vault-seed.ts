// Live setup, once per vault: creates the items that already live in 1Password before any agent runs (vault@2), so
// the protected agent can use them by op:// reference. Today one: "Sleigh Dispatch Deploy Key" (an API Credential
// with a synthetic value in its `credential` field). Skips an item whose title exists. Tagged "nutcracker-seed", so
// vault:purge and a demo reset never delete it. Each create is one write against the shared budget. Prints counts
// only. Run: op run --environment <id> -- npm run vault:seed
import { BUDGET_FILE, sdkClient, seedItems } from "../layer/vault/onepassword";
import { SEEDED_ITEMS, syntheticDeployKey } from "../layer/vault/opref";

try {
  const { created, existing } = await seedItems(await sdkClient(), SEEDED_ITEMS, () => syntheticDeployKey(), { budgetFile: BUDGET_FILE });
  console.log(JSON.stringify({ status: "ok", created, existing }));
} catch (e) {
  console.log(JSON.stringify({ status: "failed", error: e instanceof Error ? e.message : "error" }));
  process.exit(1);
}
