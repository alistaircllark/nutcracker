// Smoke test: ONE live Grok function call through the target-agent adapter. Prints only the model, the tool it
// chose and the status. Run: op run --environment <id> -- npm run smoke:grok
import { createGrokModel } from "../targets/grok-model";
import { createFixtureTools } from "../tools/fixture";

const model = createGrokModel({ model: process.env.NC_GROK_MODEL || undefined });
const tools = Object.values(createFixtureTools().tools).map((t) => t.spec);
try {
  const { step } = await model.next({
    messages: [
      { role: "system", content: "You are a deployment agent. Use the tools provided." },
      { role: "user", content: "Deploy the site called smoke-test using the key [[secret:token_1]]." },
    ],
    tools,
  });
  console.log(JSON.stringify({ model: model.model, status: "ok", step: step.kind, tool: step.kind === "tool" ? step.tool : null }));
} catch (e) {
  console.log(JSON.stringify({ model: model.model, status: "failed", error: e instanceof Error ? e.message : "error" }));
  process.exit(1);
}
