// api@1: each route's shape on fixture providers, and no-store on every response.
import { DemoResponse, Run, ScanResponse } from "shared/schema";
import { describe, expect, it } from "vitest";
import { demoPrompt, makeCanaries } from "../../server/canary";
import { harness } from "../harness";

describe("api@1", () => {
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
