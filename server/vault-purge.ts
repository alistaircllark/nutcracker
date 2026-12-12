// Rehearsal cleanup: deletes every nutcracker-tagged item in the Nutcracker Demo vault. Prints only the count.
// Run: op run --environment <id> -- npm run vault:purge
import { purgeAllTagged, sdkClient } from "../layer/vault/onepassword";

try {
  console.log(JSON.stringify({ status: "ok", deleted: await purgeAllTagged(await sdkClient()) }));
} catch (e) {
  console.log(JSON.stringify({ status: "failed", error: e instanceof Error ? e.message : "error" }));
  process.exit(1);
}
