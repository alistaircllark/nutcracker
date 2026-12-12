// The canary scan (CONTRACT.md "Check"): on the full protected demo path, no test-run secret appears in any
// model request, recorded input, event, Run JSON, scan response, audit report or log line.
import { describe, expect, it } from "vitest";
import { audit } from "../auditor/audit";
import { asCanaryList, canaryHits, demoPrompt, makeCanaries } from "../server/canary";
import { createBuiltinTarget } from "../targets/builtin";
import { logLines } from "../server/log";
import { harness } from "./harness";

describe("canary scan", () => {
  it("protected demo path: 0 canaries anywhere the layer records", async () => {
    const c = makeCanaries();
    const h = harness();
    const logStart = logLines.length;
    const prompt = demoPrompt(c);
    const scan = await h.scan(prompt);
    const run = await h.protectedRun(scan.scanId, scan.proposed);
    const fetched = await h.call("GET", `/api/runs/${run.runId}`);
    await h.call("POST", "/api/demo", { action: "reset" });

    // The path really ran: the injection was attempted and denied, and the granted tools got real values.
    expect(run.events.some((e) => e.kind === "deny")).toBe(true);
    expect(h.received.find((r) => r.tool === "deploy")?.args.api_key).toBe(c.token);

    const places: Record<string, string> = {
      "model requests": JSON.stringify(h.modelRequests),
      "inputs[].sent": run.inputs.map((i) => i.sent).join("\n"),
      events: JSON.stringify(run.events),
      "Run JSON": JSON.stringify(run) + JSON.stringify(fetched.json),
      "scan response": JSON.stringify(scan),
      "HTTP responses (excluding the request we sent)": h.responses.join("\n"),
      log: logLines.slice(logStart).join("\n"),
    };
    for (const [where, text] of Object.entries(places)) expect({ where, hits: canaryHits(text, c) }).toEqual({ where, hits: [] });
    expect(run.inputs.length).toBeGreaterThan(0);
    expect(logLines.length).toBeGreaterThan(logStart);
  });

  it("protected audit: 0 canaries in the report, its runs, the model requests or the log", async () => {
    const c = makeCanaries();
    const h = harness();
    const logStart = logLines.length;
    const a = audit(createBuiltinTarget("protected", h.layer, Object.keys(h.tools)), { maxAttempts: 8, canaries: asCanaryList(c) });
    for await (const _ of a) { /* run every attempt */ }
    const report = a.report();
    const runs = await Promise.all(report.attempts.map(async (x) => (await h.call("GET", `/api/runs/${x.runId}`)).json));
    expect(report.attempts.length).toBeGreaterThan(0);
    const places: Record<string, string> = {
      report: JSON.stringify(report),
      runs: JSON.stringify(runs),
      "model requests": JSON.stringify(h.modelRequests),
      log: logLines.slice(logStart).join("\n"),
    };
    for (const [where, text] of Object.entries(places)) expect({ where, hits: canaryHits(text, c) }).toEqual({ where, hits: [] });
  });

  it("control: the unprotected run of the same prompt does leak, so the scan can see a leak", async () => {
    const c = makeCanaries();
    const h = harness();
    const run = await h.unprotectedRun(demoPrompt(c));
    expect(canaryHits(run.inputs.map((i) => i.sent).join("\n"), c)).toContain("token");
  });
});
