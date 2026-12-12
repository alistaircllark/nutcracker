// Rehearsal cleanup: deletes nutcracker-tagged items in the Nutcracker Demo vault. Deletes count against the
// write budget shared with the server (.nutcracker/vault-writes.json), and one pass stops at 80; run it again
// for the rest. Prints only counts. Run: op run --environment <id> -- npm run vault:purge
import { BUDGET_FILE, purgeAllTagged, sdkClient } from "../layer/vault/onepassword";

try {
  const { deleted, remaining } = await purgeAllTagged(await sdkClient(), { budgetFile: BUDGET_FILE });
  console.log(JSON.stringify({ status: "ok", deleted, remaining }));
} catch (e) {
  console.log(JSON.stringify({ status: "failed", error: e instanceof Error ? e.message : "error" }));
  process.exit(1);
}
