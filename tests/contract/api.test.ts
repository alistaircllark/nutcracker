// api@4: each route's shape on fixture providers, and no-store on every response; the scan runs the rules, then
// the sweeper over what they missed.
import { DemoResponse, Run, ScanResponse, type SweepYield } from "shared/schema";
import { describe, expect, it } from "vitest";
import type { Sweeper } from "../../layer/sweep";
import { logLines } from "../../server/log";
import { demoPrompt, makeCanaries } from "../../server/canary";
import { createFixtureModel } from "../../targets/fixture-model";
import { createFixtureTools } from "../../tools/fixture";
import { createFixtureVault } from "../../layer/vault/fixture";
import { createLayer } from "../../layer/pipeline";
import { createRules } from "../../layer/rules";
import { harness } from "../harness";

describe("api@4", () => {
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

describe("api@4 scan: rules, then the sweeper", () => {
  it("rule-only prompt: every finding is a rule's, sealed in order, sweeper ok", async () => {
    const h = harness();
    const c = fresh();
    const r = ScanResponse.parse((await h.call("POST", "/api/scan", { prompt: `deploy with ${c.token} and card ${c.card}` })).json);
    expect(r.findings.map((f) => f.source)).toEqual(["pattern", "pattern"]);
    expect(r.sweeper).toMatchObject({ provider: "fixture", status: "ok", failedFlags: 0 });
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
