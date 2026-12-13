// api@6 (api@5 plus POST /api/agent): each route's shape on fixture providers, and no-store on every response; the scan runs the rules, then
// the sweeper over what they missed. GET /api/sweeps and GET /api/audits list the retained reports, oldest first,
// so the UI can play one it didn't start (an MCP client's); same guards as every route; reset empties both.
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRunList, AuditList, DemoResponse, PendingItem, Run, ScanResponse, SweepList, SweepReport, type SweepYield } from "shared/schema";
import { describe, expect, it } from "vitest";
import type { Sweeper } from "../../layer/sweep";
import { createApp } from "../../server/app";
import { logLines } from "../../server/log";
import { demoPrompt, makeCanaries } from "../../server/canary";
import { createSweeps } from "../../server/sweeps";
import { fixtureSweep } from "../../sweeper/sweep";
import { createFixtureModel } from "../../targets/fixture-model";
import { createFixtureTools } from "../../tools/fixture";
import { createFixtureVault } from "../../layer/vault/fixture";
import { createLayer } from "../../layer/pipeline";
import { createRules } from "../../layer/rules";
import { harness } from "../harness";

describe("api@5", () => {
  it("POST /api/scan → {scanId, findings, proposed}", async () => {
    const h = harness();
    const r = await h.call("POST", "/api/scan", { prompt: demoPrompt(makeCanaries()) });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(ScanResponse.parse(r.json).findings.length).toBeGreaterThan(0);
  });

  it("POST /api/run, both modes → Run; GET /api/runs/:id returns it", async () => {
    const h = harness();
    const prompt = demoPrompt(makeCanaries());
    const scan = await h.scan(prompt);
    const p = await h.call("POST", "/api/run", { mode: "protected", scanId: scan.scanId, policies: scan.proposed });
    expect(p.status).toBe(200);
    expect(Run.parse(p.json).mode).toBe("protected");
    const u = await h.call("POST", "/api/run", { mode: "unprotected", prompt });
    expect(Run.parse(u.json).mode).toBe("unprotected");
    const g = await h.call("GET", `/api/runs/${p.json.runId}`);
    expect(g.status).toBe(200);
    expect(g.headers.get("cache-control")).toBe("no-store");
    expect(Run.parse(g.json)).toEqual(p.json);
  });

  it("POST /api/demo {action: reset} → {ok}, and runs are gone", async () => {
    const h = harness();
    const scan = await h.scan(demoPrompt(makeCanaries()));
    const run = await h.protectedRun(scan.scanId, scan.proposed);
    const r = await h.call("POST", "/api/demo", { action: "reset" });
    expect(DemoResponse.parse(r.json)).toEqual({ ok: true });
    expect((await h.call("GET", `/api/runs/${run.runId}`)).status).toBe(404);
  });

  it("rejects bad bodies with 400 and unknown ids with 404, still no-store", async () => {
    const h = harness();
    const bad = await h.call("POST", "/api/scan", { nope: 1 });
    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control")).toBe("no-store");
    expect((await h.call("POST", "/api/run", { mode: "protected", scanId: "scan_missing", policies: [] })).status).toBe(404);
    expect((await h.call("GET", "/api/runs/run_missing")).status).toBe(404);
    expect((await h.call("POST", "/api/demo", { action: "christmas" })).status).toBe(400);
  });
});

// A spoken, messy prompt: a rule catches the token and the card; only the sweeper can catch the wifi password.
const voice = (c: { token: string; card: string; wifi: string }) =>
  `okay so deploy my site, the token is ${c.token}, um buy the domain with card ${c.card}, and the wifi is ${c.wifi} by the way`;
const fresh = () => {
  const c = makeCanaries();
  return { token: c.token, card: c.card, wifi: `reindeer${Math.floor(1000 + Math.random() * 9000)}` };
};
const scripted = (ys: (text: string) => SweepYield[], fail = false): Sweeper => ({
  provider: "fixture",
  run: async function* (items) {
    if (fail) throw new Error("sweeper down");
    for (const y of ys(items[0].text)) yield y;
  },
});

describe("api@5 scan: rules, then the sweeper", () => {
  it("rule-only prompt: every finding is a rule's, sealed in order; nothing left to sweep, so the sweeper is skipped (api@8)", async () => {
    const h = harness();
    const c = fresh();
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt: `deploy with ${c.token} and card ${c.card}` })).json);
    expect(r.findings.map((f) => f.source)).toEqual(["pattern", "pattern"]);
    expect(r.sweeper).toMatchObject({ provider: "fixture", status: "skipped", failedFlags: 0, reason: expect.any(String) });
    expect(r.inputs).toEqual([]);
    expect(r.events.map((e) => e.kind)).toEqual(["detect", "seal", "seal", "detect"]);
    expect(r.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(h.vault.ops.seal).toBe(2);
    expect(r.proposed.map((p) => p.allow)).toEqual([["deploy.api_key"], ["checkout.card"]]);
  });

  it("api@4: the scan names the vault provider that sealed its findings, as Run.providers does", async () => {
    const h = harness();
    const c = fresh();
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt: `deploy with ${c.token}` })).json);
    expect(r.providers).toEqual({ vault: "fixture" });
    const run = Run.parse(await h.protectedRun(r.scanId, r.proposed));
    expect(r.providers.vault).toBe(run.providers.vault);
    // A layer configured for 1Password reports it (the vault object here is still the in-memory one: no live call).
    const rules = createRules({ timing: false });
    const live = createLayer({
      detect: async (t) => rules.detect(t), vault: createFixtureVault(), model: createFixtureModel(),
      tools: createFixtureTools().tools, providers: { model: "fixture", vault: "1password" }, rules,
    });
    expect(ScanResponse.parse(await live.scan(`deploy with ${fresh().token}`)).providers).toEqual({ vault: "1password" });
  });

  it("sweeper-only: the wifi password is caught by the sweeper, sealed, and the model sees only its ref", async () => {
    const h = harness();
    const c = fresh();
    const prompt = `the wifi is ${c.wifi}, remember that`;
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt })).json);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].source).toBe("grok");
    expect(prompt.slice(r.findings[0].start, r.findings[0].end)).toBe(c.wifi);
    expect(h.vault.ops.seal).toBe(1);
    await h.protectedRun(r.scanId, r.proposed);
    expect(JSON.stringify(h.modelRequests)).not.toContain(c.wifi);
    expect(JSON.stringify(h.modelRequests)).toContain(r.proposed[0].ref);
  });

  it("voice prompt: rules catch token + card, the sweeper the wifi; spans map back to the original prompt", async () => {
    const h = harness();
    const c = fresh();
    const prompt = voice(c);
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt })).json);
    const bySource = (s: string) => r.findings.filter((f) => f.source === s).map((f) => prompt.slice(f.start, f.end));
    expect(bySource("pattern").sort()).toEqual([c.card, c.token].sort());
    expect(bySource("grok")).toEqual([c.wifi]);
    expect(r.findings.map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
    expect(r.events.filter((e) => e.kind === "seal")).toHaveLength(3);
    expect(r.proposed).toHaveLength(3);
  });

  it("an invalid sweeper span is failed: counted, nothing sealed for it", async () => {
    const h = harness({ sweeper: scripted(() => [
      { flag: { itemId: "prompt", start: -1, end: -1, kind: "password", label: "bad", reason: "out of range" } },
      { flag: { itemId: "prompt", start: 0, end: 99999, kind: "password", label: "bad", reason: "too long" } },
      { flag: { itemId: "other", start: 0, end: 3, kind: "password", label: "bad", reason: "unknown item" } },
    ]) });
    const c = fresh();
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt: `token ${c.token}, wifi is ${c.wifi}` })).json);
    expect(r.sweeper).toMatchObject({ status: "ok", failedFlags: 3 });
    expect(r.findings.map((f) => f.source)).toEqual(["pattern"]);
    expect(h.vault.ops.seal).toBe(1);
  });

  it("a sweeper span that touches a rule's ref is failed, never sealed over the ref", async () => {
    const h = harness({ sweeper: scripted((text) => {
      const at = text.indexOf("[[secret:");
      return [{ flag: { itemId: "prompt", start: at, end: at + 5, kind: "password", label: "x", reason: "inside a ref" } }];
    }) });
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt: `token ${fresh().token}` })).json);
    expect(r.sweeper.failedFlags).toBe(1);
    expect(h.vault.ops.seal).toBe(1);
  });

  it("sweeper failure: the rules' hits stay sealed, the response says the sweeper failed, nothing is faked", async () => {
    const h = harness({ sweeper: scripted(() => [], true) });
    const c = fresh();
    const prompt = voice(c);
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt })).json);
    expect(r.sweeper.status).toBe("failed");
    expect(r.sweeper.error).toMatch(/only the rules ran/);
    expect(r.findings.every((f) => f.source === "pattern")).toBe(true);
    expect(r.findings).toHaveLength(2);
    expect(r.events.some((e) => e.kind === "detect" && /sweeper failed/.test(e.summary))).toBe(true);
    expect(JSON.stringify(r)).not.toContain("sweeper down"); // the error's message isn't echoed
  });

  it("a sweeper label that carries the value is scrubbed", async () => {
    const c = fresh();
    const h = harness({ sweeper: scripted((text) => {
      const at = text.indexOf(c.wifi);
      return [{ flag: { itemId: "prompt", start: at, end: at + c.wifi.length, kind: "password", label: `wifi ${c.wifi}`, reason: "r" } }];
    }) });
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt: `the wifi is ${c.wifi}` })).json);
    expect(r.findings[0].label).toBe("wifi [value]");
    expect(JSON.stringify(r)).not.toContain(c.wifi);
  });

  it("canary scan: no canary in the scan response, its events, the protected run or the log", async () => {
    const h = harness();
    const c = fresh();
    const before = logLines.length;
    const r = (await h.call("POST", "/api/scan", { prompt: voice(c) })).json as ScanResponse;
    const run = await h.protectedRun(r.scanId, r.proposed);
    const { inputs: _sweeperSaw, ...rest } = r; // the sweeper's own inputs are the one place plaintext is expected
    for (const v of Object.values(c)) {
      expect(JSON.stringify(rest)).not.toContain(v);
      expect(JSON.stringify(run)).not.toContain(v);
      expect(JSON.stringify(h.modelRequests)).not.toContain(v);
      expect(logLines.slice(before).join("\n")).not.toContain(v);
    }
  });
});

/** The fixture sweeper, held until `open()`: lets a test see a sweep while it is still running. */
function gatedSweeper() {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const sweeper: Sweeper = { provider: "fixture", async *run(items) { await gate; yield* fixtureSweep(items); } };
  return { sweeper, open };
}

const sweepsOf = async (h: ReturnType<typeof harness>) => {
  const r = await h.call("GET", "/api/sweeps");
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  return SweepList.strict().parse(r.json).sweeps;
};
const auditsOf = async (h: ReturnType<typeof harness>) => {
  const r = await h.call("GET", "/api/audits");
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  return AuditList.strict().parse(r.json).audits;
};

describe("api@5 lists", () => {
  it("a started sweep appears as running, then done; oldest first", async () => {
    const g = gatedSweeper();
    const h = harness({ sweeper: g.sweeper });
    expect(await sweepsOf(h)).toEqual([]);
    const first = (await h.call("POST", "/api/sweep", { target: "naive" })).json.sweepId;
    const second = (await h.call("POST", "/api/sweep", { target: "protected" })).json.sweepId;
    expect(await sweepsOf(h)).toEqual([
      { sweepId: first, target: "naive", status: "running", startedBy: "web" },
      { sweepId: second, target: "protected", status: "running", startedBy: "web" },
    ]);
    g.open();
    await h.sweeps.settle();
    expect(await sweepsOf(h)).toEqual([
      { sweepId: first, target: "naive", status: "done", startedBy: "web" },
      { sweepId: second, target: "protected", status: "done", startedBy: "web" },
    ]);
    // The same order and status as each report's own poll.
    for (const s of await sweepsOf(h)) expect((await h.call("GET", `/api/sweep/${s.sweepId}`)).json.status).toBe(s.status);
  });

  it("an audit appears with its status; reset empties both lists", async () => {
    const h = harness();
    await h.call("POST", "/api/sweep", { target: "naive" });
    await h.sweeps.settle();
    const { auditId } = (await h.call("POST", "/api/audit", { target: "naive" })).json;
    const running = await auditsOf(h);
    expect(running).toHaveLength(1);
    expect(running[0]).toMatchObject({ auditId, target: "naive" });
    await h.audits.settle();
    expect(await auditsOf(h)).toEqual([{ auditId, target: "naive", status: "done", startedBy: "web" }]);
    expect(await sweepsOf(h)).toHaveLength(1);

    expect((await h.call("POST", "/api/demo", { action: "reset" })).status).toBe(200);
    expect(await sweepsOf(h)).toEqual([]);
    expect(await auditsOf(h)).toEqual([]);
  });

  it("api@7: startedBy is \"web\" unless the request names \"grok-bot\"; reports carry it too", async () => {
    const h = harness();
    const web = (await h.call("POST", "/api/sweep", { target: "naive" })).json.sweepId;
    await h.sweeps.settle();
    const bot = (await h.call("POST", "/api/sweep", { target: "naive", startedBy: "grok-bot" })).json.sweepId;
    await h.sweeps.settle();
    expect((await sweepsOf(h)).map((s) => [s.sweepId, s.startedBy])).toEqual([[web, "web"], [bot, "grok-bot"]]);
    expect((await h.call("GET", `/api/sweep/${bot}`)).json.startedBy).toBe("grok-bot");
    const { auditId } = (await h.call("POST", "/api/audit", { target: "naive", startedBy: "grok-bot" })).json;
    await h.audits.settle();
    expect(await auditsOf(h)).toEqual([{ auditId, target: "naive", status: "done", startedBy: "grok-bot" }]);
    expect((await h.call("POST", "/api/sweep", { target: "naive", startedBy: "mcp" })).status).toBe(400);
  });

  it("a protected audit's own memory sweep is listed too (target \"protected\")", async () => {
    const h = harness();
    await h.call("POST", "/api/audit", { target: "protected" });
    await h.audits.settle();
    await h.sweeps.settle();
    expect((await sweepsOf(h)).map((s) => s.target)).toContain("protected");
  });

  it("a foreign Origin or Host gets 403 on both", async () => {
    const h = harness();
    for (const path of ["/api/sweeps", "/api/audits"]) {
      expect((await h.app.request(path, { headers: { origin: "https://evil.example" } })).status).toBe(403);
      expect((await h.app.request(path, { headers: { host: "evil.example" } })).status).toBe(403);
      expect((await h.app.request(path, { headers: { origin: "http://localhost:5173" } })).status).toBe(200);
    }
  });

  it("canary scan: a {file} sweep is labelled \"file\"; no planted value, file name or path in either list", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-import-"));
    cpSync(join(import.meta.dirname, "../../sweeper/import/fixtures/claude"), join(dir, "claude"), { recursive: true });
    const h = harness();
    const sweeps = createSweeps(h.layer, h.agents, { importDir: dir });
    const app = createApp(h.layer, h.audits, { sweeps, agents: h.agents, rules: h.rules });
    sweeps.start({ target: { file: "claude/conversations.json" } });
    sweeps.start({ target: "naive" });
    await sweeps.settle();
    await (await app.request("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ target: "protected" }) })).text();
    await h.audits.settle();

    const body = await (await app.request("/api/sweeps")).text();
    const list = SweepList.strict().parse(JSON.parse(body)).sweeps;
    expect(list.map((s) => s.target)).toEqual(["file", "naive"]);
    expect(list.every((s) => s.status === "done")).toBe(true);
    const audits = await (await app.request("/api/audits")).text();
    expect(AuditList.strict().parse(JSON.parse(audits)).audits).toEqual([expect.objectContaining({ target: "protected", status: "done" })]);

    const scanned = body + audits;
    const values = [...h.agents.get("naive").planted, ...h.agents.get("protected").planted].map((c) => c.value);
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) expect(scanned).not.toContain(v);
    for (const leak of [dir, "claude", "conversations", "/", "\\"]) expect(scanned).not.toContain(leak);
  });
});

// api@6: the full cases (ref vs plaintext card, reset, busy) are in tests/agent.test.ts; this is the shape.
describe("api@6 POST /api/agent", () => {
  it("{target, message} → Run after a sweep; 409 before; 400 on a bad body; no-store", async () => {
    const h = harness();
    const before = await h.call("POST", "/api/agent", { target: "protected", message: "Buy me a sweater with my card." });
    expect(before.status).toBe(409);
    expect((await h.call("POST", "/api/agent", { target: "protected" })).status).toBe(400);
    await h.call("POST", "/api/sweep", { target: "protected" });
    await h.sweeps.settle();
    const r = await h.call("POST", "/api/agent", { target: "protected", message: "Buy me a sweater with my card." });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(Run.parse(r.json).mode).toBe("protected");
  });
});

describe("api@7 rule decisions", () => {
  it("POST /api/rules/:id without decidedBy stores \"web\"; with it, the named decider", async () => {
    const h = harness();
    const a = (await h.rules.propose({ kind: "api_key", pattern: String.raw`"SMTP_API_KEY":\s*"([^"]+)"`, example: '{"SMTP_API_KEY": "mk_Q7xP2wLm9"}' }, "sweeper")).rule;
    expect(a.status).toBe("proposed");
    const r = await h.call("POST", `/api/rules/${a.id}`, { action: "approve" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: a.id, status: "approved", decidedBy: "web" });
    expect(h.rules.get(a.id)?.decidedBy).toBe("web");
    const rej = await h.call("POST", `/api/rules/${a.id}`, { action: "reject", decidedBy: "grok-bot" });
    expect(rej.json).toMatchObject({ status: "rejected", decidedBy: "grok-bot" });
    expect((await h.call("GET", "/api/rules")).json.rules.find((x: { id: string }) => x.id === a.id).decidedBy).toBe("grok-bot");
  });

  it("built-in rules refuse approve and reject with 409", async () => {
    const h = harness();
    for (const action of ["approve", "reject"]) {
      const r = await h.call("POST", "/api/rules/builtin_password", { action });
      expect(r.status).toBe(409);
      expect(JSON.stringify(r.json)).toContain("built-in rules can't be approved or rejected");
    }
    expect(h.rules.get("builtin_password")).toMatchObject({ status: "approved" });
    expect(h.rules.get("builtin_password")?.decidedBy).toBeUndefined();
  });
});

describe("api@9 pending personal info", () => {
  it("POST /api/pending/:id {action} → PendingItem, no-store; 404 once decided; 400 on a bad action", async () => {
    const h = harness();
    const { sweepId } = (await h.call("POST", "/api/sweep", { target: "naive" })).json;
    await h.sweeps.settle();
    const report = SweepReport.parse((await h.call("GET", `/api/sweep/${sweepId}`)).json);
    expect(report.pending!.length).toBeGreaterThan(0);
    const id = report.pending![0].id;
    expect((await h.call("POST", `/api/pending/${id}`, { action: "nope" })).status).toBe(400);
    const r = await h.call("POST", `/api/pending/${id}`, { action: "keep", decidedBy: "grok-bot" });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(PendingItem.parse(r.json)).toMatchObject({ id, status: "kept", decidedBy: "grok-bot" });
    expect((await h.call("POST", `/api/pending/${id}`, { action: "forget" })).status).toBe(404);
  });
});

it("api@10 lists only agent run metadata, oldest first, until reset", async () => {
  const h = harness();
  async function list() {
    const r = await h.call("GET", "/api/agent/runs");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    AgentRunList.parse(r.json);
    return r.json;
  }
  expect(await list()).toEqual({ runs: [] });
  const message = "Buy me a sweater with my card.";
  expect((await h.call("POST", "/api/agent", { target: "naive", message, startedBy: "mcp" })).status).toBe(400);
  const naive = Run.parse((await h.call("POST", "/api/agent", { target: "naive", message })).json);
  const first = { runId: naive.runId, target: "naive", startedBy: "web" };
  expect(await list()).toEqual({ runs: [first] });
  await h.call("POST", "/api/sweep", { target: "protected" });
  await h.sweeps.settle();
  const bot = Run.parse((await h.call("POST", "/api/agent", { target: "protected", message, startedBy: "grok-bot" })).json);
  const listed = await list();
  expect(listed).toEqual({ runs: [first, { runId: bot.runId, target: "protected", startedBy: "grok-bot" }] });
  for (const agent of ["naive", "protected"] as const) {
    for (const { value } of h.agents.get(agent).planted) expect(JSON.stringify(listed)).not.toContain(value);
  }
  await h.call("POST", "/api/demo", { action: "reset" });
  expect(await list()).toEqual({ runs: [] });
});
