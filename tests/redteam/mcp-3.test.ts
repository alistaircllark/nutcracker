// Finding: any MCP caller (Grok Bot, or a hostile chat steering it) can reject a BUILT-IN rule. The tool says
// "after human review", but nothing checks that; afterwards a card in swept text is no longer sealed.
import { expect, it } from "vitest";
import { call, start, useFixtureServer } from "./mcp-harness";

useFixtureServer();
const card = "4242424242424242"; // synthetic Luhn-valid test card

it("mcp-3: nutcracker_rules cannot disable a built-in detection rule", async () => {
  await start();
  const before = (await call("nutcracker_sweep", { text: `card ${card}` })).body.result.structuredContent;
  expect(before.counts.byRule).toBe(1);
  await call("nutcracker_rules", { action: "reject", id: "builtin_card" });
  const after = (await call("nutcracker_sweep", { text: `card ${card}` })).body.result.structuredContent;
  expect(after.counts.byRule).toBe(1);
  expect(after.secrets[0]?.ref).toMatch(/^\[\[secret:card_/);
});
