// A second process for tests/layer/rules-store.test.ts: proposes `count` rules into the shared store and prints the
// ids it was given. Run with tsx from the repo root: tsx tests/layer/rules-store-child.ts <file> <count>
import { createRules } from "../../layer/rules";

const [file, count] = process.argv.slice(2);
const rules = createRules({ store: file, timing: false });
const ids: string[] = [];
for (let i = 0; i < Number(count); i++) {
  const { rule } = await rules.propose({ kind: "api_key", pattern: String.raw`"SMTP_API_KEY":\s*"([^"]+)"`, example: '{"SMTP_API_KEY": "mk_Q7xP2wLm9"}' }, "sweeper");
  ids.push(rule.id);
}
console.log(JSON.stringify(ids));
