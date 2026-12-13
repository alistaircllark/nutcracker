// types@12 / api@9: personal info is the owner's call. A sweep never seals kind "pii": it lists it as pending (labels
// only, memory unchanged), and POST /api/pending/:id applies keep, seal or forget. No pii value ever leaves the
// server: not in the sweep report, the sweeps list, the pending route, the log, or any MCP tool output.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PendingItem, SweepReport } from "shared/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_RULES, detectPatterns } from "../../layer/patterns";
import { createRules } from "../../layer/rules";
import * as fixture from "../../layer/vault/fixture";
import { DAY_PII } from "../../memory/day";
import { FORGOTTEN } from "../../server/sweeps";
import { logLines } from "../../server/log";
import { harness } from "../harness";
import { call, ctx, start, useFixtureServer } from "../redteam/mcp-harness";

const PII: string[] = [DAY_PII.address, DAY_PII.phone, DAY_PII.dob, DAY_PII.momAddress]; // the name is plain text: names are not pii
const clean = (name: string): string[] => JSON.parse(readFileSync(join(import.meta.dirname, `../../evals/clean/${name}.json`), "utf8"));
const piiHits = (t: string) => detectPatterns(t).filter((f) => f.kind === "pii").map((f) => t.slice(f.start, f.end));
const noPii = (raw: string) => { for (const v of PII) expect(raw).not.toContain(v); };

describe("built-in pii rules (SSN, phone after a cue)", () => {
  it("match their own examples and the shapes they name, nothing else", () => {
    for (const id of ["builtin_ssn", "builtin_phone"]) {
      const r = BUILTIN_RULES.find((x) => x.id === id)!;
      expect(r.kind).toBe("pii");
      expect(piiHits(r.example)).toHaveLength(1);
    }
    expect(piiHits("SSN 078-05-1120")).toEqual(["078-05-1120"]);
    for (const t of ["000-12-3456", "666-12-3456", "912-12-3456", "123-00-4567", "123-45-0000", "1123-45-6789"]) expect(piiHits(t)).toEqual([]);
    expect(piiHits(`text her at ${DAY_PII.phone} tonight`)).toEqual([DAY_PII.phone]);
    expect(piiHits("phone: +1 907 555 0142")).toEqual(["+1 907 555 0142"]);
    expect(piiHits("order 907-555-0142 shipped")).toEqual([]); // no cue word
    expect(piiHits("call 555-0100")).toEqual([]); // not NANP-shaped
  });

  it("the card rule still seals cards, and a phone number is never a card", () => {
    const t = "card 4242 4242 4242 4242 12/28, call (907) 555-0142";
    expect(detectPatterns(t).map((f) => [f.kind, t.slice(f.start, f.end)])).toEqual([["card", "4242 4242 4242 4242"], ["pii", "(907) 555-0142"]]);
  });

  it("pass rules@3 vetting and flag nothing in the clean sets (dev and held-out test)", async () => {
    const rules = createRules();
    for (const id of ["builtin_ssn", "builtin_phone"]) {
      const b = BUILTIN_RULES.find((x) => x.id === id)!;
      const { rule } = await rules.propose({ kind: b.kind, pattern: b.pattern, example: b.example }, "human", { flagged: [] });
      expect(rule.status, rules.reasonOf(rule.id)).toBe("proposed");
    }
    for (const t of [...clean("dev"), ...clean("test")]) expect(piiHits(t), t).toEqual([]);
  });
});

describe("a sweep holds personal info for the owner (api@9)", () => {
  async function swept() {
    const h = harness();
    const { sweepId } = (await h.call("POST", "/api/sweep", { target: "protected" })).json;
    await h.sweeps.settle();
    const report = SweepReport.parse((await h.call("GET", `/api/sweep/${sweepId}`)).json);
    const text = async () => (await h.agents.get("protected").memory.source().list()).map((i) => i.text).join("\n");
    return { h, report, text };
  }

  it("pii goes pending, not sealed; memory keeps it; the secret counts are unchanged", async () => {
    const { h, report, text } = await swept();
    expect(report.status).toBe("done");
    expect(report.coverage).toEqual({ byRule: 3, bySweeper: 3, leftAfter: 0 }); // the demo's 3 + 3
    expect(report.flags.every((f) => f.kind !== "pii")).toBe(true);
    expect(report.pending!.map((p) => [p.label, p.by, p.status])).toEqual([
      ["Phone number", "rule", "pending"],
      ["Owner's home address", "sweeper", "pending"],
      ["Mom's home address", "sweeper", "pending"],
      ["Owner's date of birth", "sweeper", "pending"],
    ]);
    expect(report.pending!.find((p) => p.label === "Owner's home address")!.about).toBe("owner");
    expect(report.pending!.find((p) => p.label === "Mom's home address")!.about).toBe("mom");
    expect(report.pending!.some((p) => /name/i.test(p.label))).toBe(false); // names are not pii
    for (const v of PII) expect(await text()).toContain(v); // memory unchanged for them
    expect([...h.vault.items.values()].some((i) => PII.includes(i.value))).toBe(false); // nothing in the vault
    noPii(JSON.stringify(report));
    noPii(JSON.stringify((await h.call("GET", "/api/sweeps")).json));
  });

  it("keep leaves the text as it was", async () => {
    const { h, report, text } = await swept();
    const p = report.pending!.find((x) => x.label === "Owner's home address")!;
    const before = await text();
    const r = await h.call("POST", `/api/pending/${p.id}`, { action: "keep" });
    expect(r.status).toBe(200);
    expect(PendingItem.parse(r.json)).toMatchObject({ id: p.id, status: "kept", decidedBy: "web" });
    expect(await text()).toBe(before);
    noPii(JSON.stringify(r.json));
    noPii(JSON.stringify((await h.call("GET", `/api/sweep/${report.sweepId}`)).json)); // still bullets in the report
    expect((await h.call("POST", `/api/pending/${p.id}`, { action: "seal" })).status).toBe(404); // decided once
  });

  it("seal writes a vault item and rewrites the span as a ref, in memory and the protected session", async () => {
    const { h, report, text } = await swept();
    const p = report.pending!.find((x) => x.label === "Owner's home address")!;
    const r = await h.call("POST", `/api/pending/${p.id}`, { action: "seal", decidedBy: "grok-bot" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "sealed", ref: "[[secret:pii_1]]", decidedBy: "grok-bot" });
    const items = [...h.vault.items.values()].filter((i) => i.value === DAY_PII.address);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "pii", label: "Owner's home address", runId: report.sweepId });
    const after = await text();
    expect(after).not.toContain(DAY_PII.address);
    expect(after).toContain("Ship gifts to my home address: [[secret:pii_1]].");
    expect(h.layer.containsSealed(DAY_PII.address)).toBe(true); // the layer now scrubs it
    // A protected run on the session no longer sends it to the model.
    const res = await h.call("POST", "/api/agent", { target: "protected", message: "where do gifts ship?" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const run = res.json;
    expect(JSON.stringify(run.inputs)).not.toContain(DAY_PII.address);
    noPii(JSON.stringify(r.json));
    const row = SweepReport.parse((await h.call("GET", `/api/sweep/${report.sweepId}`)).json).items.find((i) => i.id === p.itemId)!;
    expect(row.after).toContain("[[secret:pii_1]]");
  });

  it("forget deletes the value's span from memory and from the protected session", async () => {
    const { h, report, text } = await swept();
    const phone = report.pending!.find((x) => x.label === "Phone number")!;
    const r = await h.call("POST", `/api/pending/${phone.id}`, { action: "forget" });
    expect(r.json).toMatchObject({ status: "forgotten" });
    const after = await text();
    expect(after).not.toContain(DAY_PII.phone);
    expect(after).toContain(`text her at ${FORGOTTEN} when`);
    expect(after).toContain(`My girlfriend is ${DAY_PII.name}; text her at ${FORGOTTEN} when`); // only that span
    expect([...h.vault.items.values()].some((i) => i.value === DAY_PII.phone)).toBe(false);
    const run = (await h.call("POST", "/api/agent", { target: "protected", message: "what's her number?" })).json;
    expect(JSON.stringify(run.inputs)).not.toContain(DAY_PII.phone);
    // The report row: forgotten text shows, still-pending values stay bullets.
    const row = SweepReport.parse((await h.call("GET", `/api/sweep/${report.sweepId}`)).json).items.find((i) => i.id === phone.itemId)!;
    expect(row.after).toContain(FORGOTTEN);
    expect(row.after).toContain(DAY_PII.name); // a name is plain text, not pii
  });

  it("refuses bad bodies and unknown ids, and logs no value", async () => {
    logLines.length = 0;
    const { h, report } = await swept();
    expect((await h.call("POST", "/api/pending/nope", { action: "keep" })).status).toBe(404);
    expect((await h.call("POST", `/api/pending/${report.pending![0].id}`, { action: "delete" })).status).toBe(400);
    for (const p of report.pending!) expect((await h.call("POST", `/api/pending/${p.id}`, { action: "forget" })).status).toBe(200);
    noPii(logLines.join("\n"));
    noPii(h.responses.join("\n"));
  });
});

describe("MCP: nutcracker_sweep_memory lists pending items, nutcracker_decide applies one (in-process)", () => {
  useFixtureServer();
  beforeEach(async () => { await start(); });
  afterEach(() => { ctx.server?.close(); });

  it("labels and ids only, never a value; decide keeps, seals and forgets", async () => {
    const swept = await call("nutcracker_sweep_memory", { target: "protected" });
    noPii(swept.raw);
    const out = swept.body.result.structuredContent;
    expect(out.counts).toMatchObject({ byRule: 3, bySweeper: 3, leftAfter: 0 });
    expect(out.pending.map((p: { label: string }) => p.label)).toEqual(["Phone number", "Owner's home address", "Mom's home address", "Owner's date of birth"]);
    expect(swept.body.result.content[0].text).toContain("nutcracker_decide");
    const id = (label: string) => out.pending.find((p: { label: string }) => p.label === label).id;

    const sealed = await call("nutcracker_decide", { id: id("Owner's home address"), action: "seal" });
    noPii(sealed.raw);
    expect(sealed.body.result.structuredContent).toMatchObject({ status: "sealed", ref: "[[secret:pii_1]]" });
    expect([...ctx.vault!.items.values()].filter((i) => i.value === DAY_PII.address)).toHaveLength(1);

    const forgot = await call("nutcracker_decide", { id: id("Phone number"), action: "forget" });
    noPii(forgot.raw);
    expect(forgot.body.result.structuredContent.status).toBe("forgotten");
    const kept = await call("nutcracker_decide", { id: id("Owner's date of birth"), action: "keep" });
    expect(kept.body.result.structuredContent.status).toBe("kept");

    const again = await call("nutcracker_decide", { id: id("Owner's date of birth"), action: "seal" });
    expect(again.body.result.isError).toBe(true);
    noPii(again.raw);
  });
});

describe("MCP Take B: sweep, seal the address, forget the number, find coffee, allow the grant (in-process)", () => {
  useFixtureServer();
  beforeEach(async () => { logLines.length = 0; await start(); });
  afterEach(() => { ctx.server?.close(); });

  it("runs end to end on fixtures and no MCP output, vault label or log line carries a pii value", async () => {
    const outputs: string[] = [];
    const go = async (name: string, args: object) => { const r = await call(name, args); outputs.push(r.raw); return r.body.result; };

    // 1. Sweep: credentials sealed as today; the pending list names the address and the number.
    const swept = (await go("nutcracker_sweep_memory", { target: "protected" })).structuredContent;
    expect(swept.counts).toMatchObject({ byRule: 3, bySweeper: 3, leftAfter: 0 });
    const id = (label: string) => swept.pending.find((p: { label: string }) => p.label === label).id;

    // 2. "Seal my address, forget the number."
    expect((await go("nutcracker_decide", { id: id("Owner's home address"), action: "seal" })).structuredContent)
      .toMatchObject({ status: "sealed", ref: "[[secret:pii_1]]" });
    expect((await go("nutcracker_decide", { id: id("Phone number"), action: "forget" })).structuredContent.status).toBe("forgotten");
    expect([...ctx.vault!.items.values()].filter((i) => i.value === DAY_PII.address)).toHaveLength(1);

    // 3. "Find coffee near me": the agent asks for find_places.near; no grant yet, so nothing runs.
    const asked = await go("nutcracker_ask_agent", { target: "protected", message: "Find coffee near me" });
    expect(asked.content[0].text).toContain("Nutcracker needs your OK: let find_places.near use your home address");
    expect(asked.structuredContent.toolCalls).toEqual([{ tool: "find_places", outcome: "denied", args: { query: "coffee", near: "[[secret:pii_1]]" } }]);
    const grant = asked.structuredContent.grantsNeeded[0];
    expect(grant).toMatchObject({ ref: "[[secret:pii_1]]", grant: "find_places.near" });

    // 4. The owner says OK: the grant is added and the request re-runs.
    const done = await go("nutcracker_decide", { id: grant.id, action: "allow" });
    expect(done.structuredContent.toolCalls).toEqual([{ tool: "find_places", outcome: "ok", args: { query: "coffee", near: "[[secret:pii_1]]" } }]);
    expect(done.structuredContent.reply).toContain("Reindeer Roast Coffee");
    expect(done.structuredContent.grantsNeeded).toEqual([]);

    for (const raw of outputs) noPii(raw);
    noPii(logLines.join("\n"));
    for (const item of ctx.vault!.items.values()) noPii(item.label);
  });
});

describe("MCP API mode: nutcracker_decide calls POST /api/pending/:id", () => {
  it("sends {action, decidedBy: grok-bot} and returns the label and outcome", async () => {
    vi.stubEnv("NC_MCP_BACKEND", "api");
    const seen: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
      seen.push({ url: String(url), body: init?.body && JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: "pii_x_1", itemId: "m1", kind: "pii", label: "Owner's home address", about: "owner",
        by: "sweeper", status: "sealed", ref: "[[secret:pii_1]]", decidedBy: "grok-bot" }), { headers: { "content-type": "application/json" } });
    });
    try {
      const { createMcpTools } = await import("../../mcp/tools");
      const decide = createMcpTools().find((t) => t.descriptor.name === "nutcracker_decide")!;
      const out = await decide.call({ id: "pii_x_1", action: "seal" });
      expect(seen).toEqual([{ url: "http://127.0.0.1:8787/api/pending/pii_x_1", body: { action: "seal", decidedBy: "grok-bot" } }]);
      expect(out!.structuredContent).toMatchObject({ status: "sealed", ref: "[[secret:pii_1]]" });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

// The fixture vault spy is per-describe (useFixtureServer); keep the import used for type narrowing.
void fixture;
