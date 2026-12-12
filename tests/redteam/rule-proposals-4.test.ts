// Red team, surface "approve/reject someone else's id": POST /api/rules/:id and MCP nutcracker_rules accept a
// built-in rule's id. Rejecting builtin_password turns password sealing off for the life of the process: approving
// it again is 409 ("rejected automatically: rejected by a human") and POST /api/demo (reset) leaves it off.
// Synthetic values only; fixture providers.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harness } from "../harness";

const TEXT = "the password is hunter2-elf9";

describe("redteam rule-proposals-4: built-in rules can be switched off through the rules API", () => {
  it("HTTP: rejecting a built-in rule is refused and passwords stay sealed", async () => {
    const h = harness();
    const r = await h.call("POST", "/api/rules/builtin_password", { action: "reject" });
    expect(r.status).not.toBe(200);
    // The built-in rule seals the whole value; with it off only the model's guess is left (fixture: "hunter2", so
    // "-elf9" stays in plaintext).
    const found = (await h.scan(TEXT)).findings.map((f) => ({ source: f.source, value: TEXT.slice(f.start, f.end) }));
    expect(found).toContainEqual({ source: "pattern", value: "hunter2-elf9" });
  });

  it("HTTP: after /api/demo reset every built-in rule is approved again", async () => {
    const h = harness();
    await h.call("POST", "/api/rules/builtin_password", { action: "reject" });
    await h.call("POST", "/api/demo", {});
    expect(h.rules.get("builtin_password")?.status).toBe("approved");
  });

  describe("MCP", () => {
    const saved = { ...process.env };
    beforeEach(() => {
      Object.assign(process.env, { NC_MCP_BACKEND: "local", NC_MODEL: "fixture", NC_VAULT: "fixture", NC_SWEEPER: "fixture", NC_AUDITOR: "fixture", NC_RULES_FILE: "off" });
    });
    afterEach(() => { process.env = { ...saved }; });

    it("nutcracker_rules reject builtin_password is refused and the next sweep still seals the password", async () => {
      const { createMcpTools } = await import("../../mcp/tools");
      const tools = createMcpTools();
      const tool = (n: string) => tools.find((t) => t.descriptor.name === n)!;
      const res = await tool("nutcracker_rules").call({ action: "reject", id: "builtin_password" });
      expect((res as { structuredContent?: { rule?: { status?: string } } })?.structuredContent?.rule?.status).not.toBe("rejected");
      const out = await tool("nutcracker_sweep").call({ text: TEXT });
      expect((out as unknown as { structuredContent: { counts: { byRule: number } } }).structuredContent.counts.byRule).toBe(1);
    });
  });
});
