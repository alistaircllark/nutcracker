// The site follows agent asks (and grant re-runs) started in Grok Bot (api@10), the way it already follows sweeps
// and audits: it polls GET /api/agent/runs and plays any run it did not start itself. Fixture runs, fake fetch.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../../shared/schema";
import { live, type Api } from "../../web/src/api";
import { Director, originLabel, type View } from "../../web/src/director";

const runFixture = (name: string): Run => JSON.parse(readFileSync(new URL(`../../fixtures/runs/${name}.json`, import.meta.url), "utf8")) as Run;

type Reply = { status?: number; json?: unknown; text?: string };
type Routes = Record<string, Reply | (() => Reply)>;

/** A fake server: `routes` maps "METHOD /path" to an answer; anything else is the plain-text 404 Hono sends. */
function fakeServer(routes: Routes) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    calls.push(key);
    const r = routes[key];
    const reply = typeof r === "function" ? r() : r;
    if (!reply) return new Response("404 Not Found", { status: 404 });
    if (reply.text !== undefined) return new Response(reply.text, { status: reply.status ?? 200 });
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  });
  return calls;
}

/** A diagram that does nothing: every move resolves at once. */
function fakeBoard() {
  const state: Record<string | symbol, unknown> = {};
  return new Proxy(state, {
    get: (t, k) => (k in t ? t[k] : () => Promise.resolve()),
    set: (t, k, v) => ((t[k] = v), true),
  });
}

type Inside = { api: Api; stage: unknown; current: Promise<void>; watchOthers(): Promise<void> };
function demo() {
  const d = new Director();
  const inside = d as unknown as Inside;
  inside.api = live;
  inside.stage = fakeBoard();
  d.view = { ...d.view, mode: "demo" } as View;
  const poll = async () => {
    await inside.watchOthers();
    await inside.current;
  };
  return { d, poll };
}

const grant = { id: "grant_1", ref: "[[secret:pii_1]]", kind: "pii", label: "Mom's home address", grant: "delivery_estimate.address", question: "Nutcracker needs your OK: let delivery_estimate.address use Mom's home address" };

afterEach(() => vi.unstubAllGlobals());

describe("web follows agent runs started in Grok Bot (api@10)", () => {
  it("plays a Grok Bot ask with its denied calls and grant prompt, labelled, then the re-run Grok Bot approved", async () => {
    const asked = { ...runFixture("protected-denied"), runId: "run_gb1", grantsNeeded: [grant] };
    const rerun = { ...runFixture("protected-ok"), runId: "run_gb2" };
    let list: unknown[] = [];
    const calls = fakeServer({
      "GET /api/agent/runs": () => ({ json: { runs: list } }),
      "GET /api/sweeps": { json: { sweeps: [] } },
      "GET /api/audits": { json: { audits: [] } },
      "GET /api/runs/run_gb1": { json: asked },
      "GET /api/runs/run_gb2": { json: rerun },
    });
    const { d, poll } = demo();
    await poll(); // first look: nothing yet
    expect(d.view.origin).toBe("");

    list = [{ runId: "run_gb1", target: "protected", startedBy: "grok-bot" }];
    await poll();
    expect(calls).toContain("GET /api/runs/run_gb1");
    expect(d.view.act).toBe("sweep");
    expect(d.view.origin).toBe("grok-bot");
    expect(originLabel(d.view.origin)).toBe("Started in Grok Bot");
    expect(d.view.lines.filter((l) => l.kind === "deny").length).toBe(3);
    expect(d.view.grant?.id).toBe("grant_1");
    expect(d.view.caption.text).toBe(grant.question);
    expect(d.view.error).toBe("");
    expect(d.view.busy).toBe(false);

    // Grok Bot approves the grant: the server lists the re-run, attributed to Grok Bot.
    list = [...list, { runId: "run_gb2", target: "protected", startedBy: "grok-bot" }];
    await poll();
    expect(calls).toContain("GET /api/runs/run_gb2");
    expect(d.view.origin).toBe("grok-bot-approved");
    expect(originLabel(d.view.origin)).toBe("Approved in Grok Bot");
    expect(d.view.grant).toBeNull();
    expect(d.view.reply).toBe(rerun.reply);

    // Polling again plays nothing new.
    const before = calls.filter((c) => c.startsWith("GET /api/runs/")).length;
    await poll();
    expect(calls.filter((c) => c.startsWith("GET /api/runs/")).length).toBe(before);
  });

  it("never plays an ask this page made a second time", async () => {
    const mine = { ...runFixture("protected-ok"), runId: "run_web1" };
    let list: unknown[] = [];
    const calls = fakeServer({
      "GET /api/agent/runs": () => ({ json: { runs: list } }),
      "GET /api/sweeps": { json: { sweeps: [] } },
      "GET /api/audits": { json: { audits: [] } },
      "POST /api/agent": () => {
        list = [{ runId: "run_web1", target: "protected", startedBy: "web" }];
        return { json: mine };
      },
      "GET /api/runs/run_web1": { json: mine },
    });
    const { d, poll } = demo();
    await poll();
    d.view = { ...d.view, act: "sweep", sweep: { ...d.view.sweep, status: "done", target: "protected" } };
    await d.ask("Buy a sweater at sweaters.test with my card.");
    expect(d.view.reply).toBe(mine.reply);
    const lines = d.view.lines.length;

    await poll();
    await poll();
    expect(calls).not.toContain("GET /api/runs/run_web1");
    expect(d.view.origin).toBe("");
    expect(d.view.lines.length).toBe(lines);
  });

  it("a server without GET /api/agent/runs (404) is an empty list, and nothing breaks", async () => {
    const calls = fakeServer({
      "GET /api/sweeps": { json: { sweeps: [] } },
      "GET /api/audits": { json: { audits: [] } },
    });
    await expect(live.listAgentRuns()).resolves.toEqual([]);
    const { d, poll } = demo();
    await poll();
    await poll();
    expect(calls).toContain("GET /api/agent/runs");
    expect(d.view.error).toBe("");
    expect(d.view.origin).toBe("");
    expect(d.view.busy).toBe(false);

    // A JSON 404 and rows with missing fields are read defensively too.
    fakeServer({ "GET /api/agent/runs": { status: 404, json: { error: "not found" } } });
    await expect(live.listAgentRuns()).resolves.toEqual([]);
    fakeServer({ "GET /api/agent/runs": { json: { runs: [null, { target: "naive" }, { runId: "r1", startedBy: "someone" }] } } });
    await expect(live.listAgentRuns()).resolves.toEqual([{ id: "r1", target: "protected", startedBy: undefined }]);
    fakeServer({ "GET /api/agent/runs": { json: {} } });
    await expect(live.listAgentRuns()).resolves.toEqual([]);
  });
});
