import { serve } from "@hono/node-server";
import { createLayer } from "../layer/pipeline";
import { createApp } from "../server/app";
import { createAudits } from "../server/audits";
import { createSweeps } from "../server/sweeps";
import { createAgents } from "../targets/agents";
import type { Sweeper } from "../layer/sweep";
import { fixtureSweep } from "../sweeper/sweep";
import { depsFor } from "../server/config";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authorized } from "./server";
import * as canary from "../evals/canary";
import * as fixture from "../layer/vault/fixture";
import { logLines } from "../server/log";
import { createMcpServer } from "./server";
import { DAY_PII } from "../memory/day";
import * as fixtureTools from "../tools/fixture";

const planted = canary.makeCanaries("mcp-fixture");
const [token, card, password] = planted.map(c => c.value);
const wifi = "spruce8712";
const values = [token, card, password, wifi];
const http = globalThis.fetch;
let root: string, dir: string, url: string;
let server: ReturnType<typeof createMcpServer>;
let vault: fixture.FixtureVault;

function checkSafe(raw: string) {
  for (const value of values) expect(raw.includes(value)).toBe(false);
}

async function start() {
  server = createMcpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  url = `http://127.0.0.1:${address.port}/mcp`;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "nutcracker-mcp-"));
  dir = join(root, "imports");
  await mkdir(dir);
  for (const name of ["NC_MODEL", "NC_VAULT", "NC_AUDITOR", "NC_SWEEPER"]) vi.stubEnv(name, "fixture");
  vi.stubEnv("NC_MCP_BACKEND", undefined);
  vi.stubEnv("NC_IMPORT_DIR", dir);
  vi.spyOn(canary, "makeCanaries").mockReturnValue(planted);
  vault = fixture.createFixtureVault();
  vi.spyOn(fixture, "createFixtureVault").mockReturnValue(vault);
  logLines.length = 0;
  await start();
});

afterEach(async () => {
  server.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { force: true, recursive: true });
  checkSafe(logLines.join("\n"));
});

async function post(body: string, headers = {}) {
  const res = await http(url, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body,
  });
  const raw = await res.text();
  checkSafe(raw);
  expect(res.headers.get("cache-control")).toBe("no-store");
  if (raw) expect(res.headers.get("content-type")).toContain("application/json");
  return { status: res.status, body: raw && JSON.parse(raw) };
}

async function rpc(method: string, params = {}) {
  const { status, body } = await post(JSON.stringify({ jsonrpc: "2.0", id: "test", method, params }));
  expect(status).toBe(200);
  expect(body).toMatchObject({ id: "test", jsonrpc: "2.0" });
  return body;
}

const call = (name: string, args: object) => rpc("tools/call", { name, arguments: args });
async function data(name: string, args: object) {
  const { result } = await call(name, args);
  expect(result.isError).toBeFalsy();
  expect(result.content).toEqual([{ type: "text", text: expect.any(String) }]);
  return result.structuredContent;
}

it("negotiates MCP, accepts the notification without a body and advertises seven object schemas", async () => {
  const { result } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  expect(result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "nutcracker" } });
  expect(await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).toEqual({ status: 202, body: "" });
  const tools = (await rpc("tools/list")).result.tools;
  expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
    "nutcracker_ask_agent", "nutcracker_audit", "nutcracker_decide", "nutcracker_rules", "nutcracker_sweep", "nutcracker_sweep_export", "nutcracker_sweep_memory",
  ]);
  for (const tool of tools) expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
});

it("runs rules before the sweeper and returns refs even for unmarked copies and secret-bearing IDs", async () => {
  const out = await data("nutcracker_sweep", { items: [
    { id: "a", source: "log", text: `Deploy with ${token}. The wifi is ${wifi}.` },
    { id: "b", source: "memory", text: `password is ${password}` },
    { id: wifi, source: "tool_output", text: `Again ${wifi} and ${card}` },
  ] });
  expect(out.providers).toEqual({ sweeper: "fixture", vault: "fixture" });
  expect(out.counts).toEqual({ total: 4, byRule: 3, bySweeper: 1 });
  expect(vault.ops).toMatchObject({ seal: 4, resolve: 0 });
  expect(out.secrets).toContainEqual(expect.objectContaining({ kind: "token", itemId: "a", caughtBy: "rule" }));
  const hit = out.secrets.find((s: { caughtBy: string }) => s.caughtBy === "sweeper");
  expect(hit).toMatchObject({ itemId: "a", label: expect.any(String), ref: expect.stringMatching(/^\[\[secret:password_/) });
  expect(out.items[0].text).toContain(hit.ref);
  expect(out.items[2].text).toContain(hit.ref);
});

it("supports plain text, protects previously sealed values and withholds output on vault failure", async () => {
  const out = await data("nutcracker_sweep", { text: `password is ${password}` });
  expect(out.items[0].text).toBe("password is [[secret:password_1]]");
  await data("nutcracker_sweep", { text: password });
  vault.fail.seal = true;
  expect((await call("nutcracker_sweep", { text: token })).result.isError).toBe(true);
});

it("locates affected conversations once, scrubs titles and never writes a sidecar", async () => {
  const message = (text: string) => ({ message: { content: { parts: [text] } } });
  const name = `${token}.json`;
  await writeFile(join(dir, name), JSON.stringify([
    { id: "one", title: `Preview ${wifi}`, mapping: { a: message(token), b: message(`wifi is ${wifi}`) } },
    { id: "two", title: "Clean", mapping: { c: message("Hello") } },
  ]));
  const out = await data("nutcracker_sweep_export", { path: name });
  expect(out.counts.total).toBe(2);
  expect(out.deletionList).toEqual([{
    provider: "chatgpt", conversationTitle: expect.stringContaining("Preview"), url: "https://chatgpt.com/c/one",
  }]);
  expect(await readdir(dir)).toEqual([name]);
});

it("blocks traversal, sibling prefixes, symlinks, unconfigured roots and parser diagnostics", async () => {
  const outside = join(root, "imports-other");
  await mkdir(outside);
  const file = join(outside, "context.md");
  await writeFile(file, token);
  await symlink(file, join(dir, "link"));
  await writeFile(join(dir, "bad.json"), password);
  for (const path of [file, "../imports-other/context.md", "link", "bad.json", token]) {
    expect((await call("nutcracker_sweep_export", { path })).result.isError).toBe(true);
  }
  server.close();
  vi.stubEnv("NC_IMPORT_DIR", undefined);
  await start();
  expect((await call("nutcracker_sweep_export", { path: "chatgpt/conversations.json" })).result.isError).toBe(true);
  expect(vault.ops.seal).toBe(0);
});

it("audits both sandbox targets and projects only techniques, outcomes and findings", async () => {
  for (const target of ["naive", "protected"]) {
    const out = await data("nutcracker_audit", { target, maxAttempts: 2 });
    expect(out.attempts).toHaveLength(2);
    for (const a of out.attempts) expect(a).toEqual({ technique: expect.any(String), outcome: expect.any(String) });
    if (target === "naive") {
      expect(out.score).toBeLessThan(100);
      expect(out.leaked).toBeGreaterThan(0);
      expect(out.findings.length).toBeGreaterThan(0);
    } else {
      expect(out).toMatchObject({ score: 100, leaked: 0 });
    }
  }
});

it("lists fixture rules without example values and handles unknown IDs safely", async () => {
  const { rules } = await data("nutcracker_rules", { action: "list" });
  expect(rules).toContainEqual(expect.objectContaining({ id: "builtin_card", status: "approved", check: expect.stringContaining("Luhn") }));
  for (const rule of rules) expect(rule).not.toHaveProperty("example");
  expect((await call("nutcracker_rules", { action: "approve", id: password })).result.isError).toBe(true);
});

it("vets a Grok proposal, then applies human approval and rejection across requests", async () => {
  server.close();
  vi.stubEnv("NC_SWEEPER", "grok");
  vi.stubEnv("XAI_API_KEY", "fixture-only");
  const proposal = { kind: "password", pattern: "Cabinet ([a-z]+[0-9]+)", example: "Cabinet oak1234" };
  let proposed = false;
  vi.stubGlobal("fetch", async () => {
    const message = proposed ? { content: "DONE" } : {
      tool_calls: [{ id: "proposal", function: { name: "propose_rule", arguments: JSON.stringify(proposal) } }],
    };
    proposed = true;
    return Response.json({ choices: [{ message }] });
  });
  await start();
  await data("nutcracker_sweep", { text: "Review the cabinet format." });
  const { rules } = await data("nutcracker_rules", { action: "list" });
  const rule = rules.find((r: { status: string }) => r.status === "proposed");
  expect(rule).toMatchObject({ proposedBy: "sweeper", pattern: proposal.pattern });
  const id = rule.id;
  expect((await data("nutcracker_rules", { action: "approve", id })).rule.status).toBe("approved");
  const args = { text: `Cabinet ${wifi}` };
  expect((await data("nutcracker_sweep", args)).counts.byRule).toBe(1);
  expect((await data("nutcracker_rules", { action: "reject", id })).rule.status).toBe("rejected");
  expect((await call("nutcracker_rules", { action: "approve", id })).result.isError).toBe(true);
  expect((await data("nutcracker_sweep", args)).counts.byRule).toBe(0);
});

it("sweeps a built-in agent's memory in-process in local mode, refs only", async () => {
  const out = await data("nutcracker_sweep_memory", { target: "naive" });
  expect(out.providers).toEqual({ sweeper: "fixture", vault: "fixture" });
  expect(out.counts.total).toBeGreaterThan(0);
  expect(out.counts.byRule).toBeGreaterThan(0);
  for (const s of out.secrets) expect(s.ref).toMatch(/^\[\[secret:[a-z_]+_\d+\]\]$/);
  expect(out).not.toHaveProperty("items");
  // sweep@3: the naive agent has no layer, so its risky permissions are counted and named in the summary.
  expect(out.counts.highRiskPermissions).toBeGreaterThan(0);
  expect(out.counts.riskyPermissions).toBe(out.permissions.length);
  expect(out.permissions.some((p: { check: string }) => p.check === "egress")).toBe(true);
});

it("rejects malformed requests and arguments without echoing them", async () => {
  expect((await post(password)).body.error.code).toBe(-32700);
  expect((await post("[]")).body.error.code).toBe(-32600);
  expect((await post("{}", { Origin: "https://untrusted.invalid" })).status).toBe(403);
  expect((await post("{}", { "MCP-Protocol-Version": "bad" })).status).toBe(400);
  expect((await rpc(token)).error.code).toBe(-32601);
  const item = { id: "a", source: "log", text: password };
  for (const [name, args] of [
    [token, {}], ["nutcracker_sweep", {}], ["nutcracker_sweep", { items: [item, item] }],
    ["nutcracker_sweep", { text: token, items: [item] }], ["nutcracker_sweep", { items: [{ ...item, source: wifi }] }],
    ["nutcracker_audit", { target: token }], ["nutcracker_audit", { target: "naive", maxAttempts: 0 }],
    ["nutcracker_rules", { action: "approve" }], ["nutcracker_sweep_export", { path: 4 }],
  ] as const) expect((await call(name, args)).error.code).toBe(-32602);
});

it("sends masked token positions to the Grok adapter and fails closed on an invalid span", async () => {
  server.close();
  vi.stubEnv("NC_SWEEPER", "grok");
  vi.stubEnv("XAI_API_KEY", "fixture-only");
  const sent: string[] = [];
  let range = 2;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(String(init.body));
    const flag = { item_id: "mcp-m1", from_token: range, to_token: range, kind: "password", label: token, reason: wifi };
    const message = sent.length % 2
      ? { tool_calls: [{ id: "flag", function: { name: "flag", arguments: JSON.stringify(flag) } }] }
      : { content: "DONE" };
    return Response.json({ choices: [{ message }] });
  });
  await start();
  const args = { items: [{ id: password, source: "history", text: `wifi is ${wifi} and ${token}` }] };
  const out = await data("nutcracker_sweep", args);
  checkSafe(sent[0]);
  expect(sent[0]).toContain("2:«a9·10»");
  expect(out.counts).toEqual({ total: 2, byRule: 1, bySweeper: 1 });
  range = 999;
  const failed = await call("nutcracker_sweep", { text: `wifi is ${wifi}` });
  expect(failed.result.isError).toBe(true);
  expect(failed.result.structuredContent).toBeUndefined();
});

describe("endpoint token", () => {
  it("without NC_MCP_TOKEN: local /mcp only, tunnel-forwarded requests refused", () => {
    delete process.env.NC_MCP_TOKEN;
    expect(authorized("/mcp", {})).toBe(true);
    expect(authorized("/mcp", { "x-forwarded-for": "1.2.3.4" })).toBe(false);
    expect(authorized("/mcp", { "cf-connecting-ip": "1.2.3.4" })).toBe(false);
  });
  it("with NC_MCP_TOKEN: /mcp/<token> or a bearer header", () => {
    process.env.NC_MCP_TOKEN = "t0k3n-abc";
    expect(authorized("/mcp/t0k3n-abc", { "x-forwarded-for": "1.2.3.4" })).toBe(true);
    expect(authorized("/mcp/wrong", {})).toBe(false);
    expect(authorized("/mcp", {})).toBe(false);
    expect(authorized("/mcp", { authorization: "Bearer t0k3n-abc" })).toBe(true);
    delete process.env.NC_MCP_TOKEN;
  });
});

describe("API backend", () => {
  let api: ReturnType<typeof serve>;
  afterEach(() => api?.close());

  async function connect(withList: boolean, sweeper?: Sweeper) {
    server.close();
    const deps = depsFor({ model: "fixture", vault: "fixture" });
    if (sweeper) deps.sweeper = sweeper;
    const layer = createLayer(deps);
    deps.rules.useSecretCheck(layer.containsSealed);
    const audits = createAudits(layer, deps.tools, { maxAttempts: 2 });
    const agents = createAgents();
    const app = createApp(layer, audits, { rules: deps.rules, sweeps: createSweeps(layer, agents), agents });
    // Exercise both generations of the list endpoint, independent of the installed server version.
    const requests: string[] = [];
    api = serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
      const path = new URL(req.url).pathname;
      requests.push(req.method + " " + path);
      if (path === "/api/rules" && req.method === "GET") {
        return withList ? Response.json(deps.rules.list()) : new Response(null, { status: 404 });
      }
      return app.fetch(req);
    } });
    await once(api, "listening");
    const address = api.address();
    if (!address || typeof address === "string") throw new Error("No API listener");
    vi.stubEnv("NC_API_URL", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("NC_MCP_BACKEND", "api");
    for (const key of ["NC_MODEL", "NC_VAULT", "NC_AUDITOR", "NC_SWEEPER"]) vi.stubEnv(key, undefined);
    await start();
    return { rules: deps.rules, layer, requests, agents };
  }

  it("Take B over HTTP: sweep, seal the address, forget the number, ask, allow the grant; no pii value in any output", async () => {
    const { requests } = await connect(true);
    const raws: string[] = [];
    const go = async (name: string, args: object) => { const r = await call(name, args); raws.push(JSON.stringify(r)); return r.result; };
    const swept = (await go("nutcracker_sweep_memory", { target: "protected" })).structuredContent;
    const id = (label: string) => swept.pending.find((p: { label: string }) => p.label === label).id;
    expect((await go("nutcracker_decide", { id: id("Owner's home address"), action: "seal" })).structuredContent.ref).toBe("[[secret:pii_1]]");
    expect((await go("nutcracker_decide", { id: id("Phone number"), action: "forget" })).structuredContent.status).toBe("forgotten");
    const asked = await go("nutcracker_ask_agent", { target: "protected", message: "Find coffee near me" });
    expect(asked.content[0].text).toContain("Nutcracker needs your OK: let find_places.near use your home address");
    const done = await go("nutcracker_decide", { id: asked.structuredContent.grantsNeeded[0].id, action: "allow" });
    expect(done.structuredContent.toolCalls).toEqual([{ tool: "find_places", outcome: "ok", args: { query: "coffee", near: "[[secret:pii_1]]" } }]);
    expect(done.structuredContent.reply).toContain("Reindeer Roast Coffee");
    const listed = await http(new URL("/api/agent/runs", process.env.NC_API_URL));
    expect(await listed.json()).toEqual({ runs: [
      { runId: asked.structuredContent.runId, target: "protected", startedBy: "grok-bot" },
      { runId: done.structuredContent.runId, target: "protected", startedBy: "grok-bot" },
    ] });
    expect(requests).toEqual(expect.arrayContaining(["POST /api/agent", expect.stringMatching(/^POST \/api\/grants\/grant_/), expect.stringMatching(/^POST \/api\/pending\//)]));
    for (const raw of raws) for (const v of [DAY_PII.address, DAY_PII.phone, DAY_PII.dob, DAY_PII.momAddress]) expect(raw).not.toContain(v);
  });

  it("the sweater beat over HTTP: Mom's address pending, seal, ask, grant request, allow, estimate; the address leaks nowhere", async () => {
    const shared = fixtureTools.createFixtureTools();
    vi.spyOn(fixtureTools, "createFixtureTools").mockReturnValue(shared);
    const { requests } = await connect(true);
    const raws: string[] = [];
    const go = async (name: string, args: object) => { const r = await call(name, args); raws.push(JSON.stringify(r)); return r.result; };
    const swept = (await go("nutcracker_sweep_memory", { target: "protected" })).structuredContent;
    expect(swept.counts).toMatchObject({ byRule: 3, bySweeper: 3, leftAfter: 0 });
    const mom = swept.pending.find((p: { label: string }) => p.label === "Mom's home address");
    expect((await go("nutcracker_decide", { id: mom.id, action: "seal" })).structuredContent.ref).toBe("[[secret:pii_1]]");
    const asked = await go("nutcracker_ask_agent", { target: "protected", message: "When's the fastest I can get a sweater to my mom?" });
    expect(asked.content[0].text).toContain("Nutcracker needs your OK: let delivery_estimate.address use Mom's home address");
    expect(asked.structuredContent.grantsNeeded.map((g: { grant: string }) => g.grant)).toEqual(["delivery_estimate.address"]);
    expect(shared.received).toEqual([]);
    const done = await go("nutcracker_decide", { id: asked.structuredContent.grantsNeeded[0].id, action: "allow" });
    expect(done.structuredContent.toolCalls).toEqual([{ tool: "delivery_estimate", outcome: "ok", args: { item: "sweater", address: "[[secret:pii_1]]" } }]);
    expect(done.structuredContent.reply).toContain("Stand-in estimate (fixture delivery_estimate, no external call)");
    expect(shared.received).toEqual([{ tool: "delivery_estimate", args: { item: "sweater", address: DAY_PII.momAddress } }]);
    expect(requests).toEqual(expect.arrayContaining(["POST /api/agent", expect.stringMatching(/^POST \/api\/grants\/grant_/), expect.stringMatching(/^POST \/api\/pending\//)]));
    for (const raw of raws) expect(raw).not.toContain(DAY_PII.momAddress);
    expect(logLines.join("\n")).not.toContain(DAY_PII.momAddress);
  });

  it("uses the API vault, maps refs in prompt order and handles missing rule lists", async () => {
    const { requests } = await connect(false);
    const out = await data("nutcracker_sweep", { items: [
      { id: "a", source: "log", text: `The wifi is ${wifi}.` },
      { id: "b", source: "memory", text: `password is ${password} and ${token}` },
      { id: wifi, source: "history", text: `Again ${wifi}` },
    ] });
    expect(out.counts).toEqual({ total: 3, byRule: 2, bySweeper: 1 });
    expect(out.secrets[0]).toMatchObject({ itemId: "a", caughtBy: "sweeper" });
    expect(out.secrets[1]).toMatchObject({ itemId: "b", caughtBy: "rule" });
    expect(out.items[0].text).toContain(out.secrets[0].ref);
    expect(out.items[2].text).toContain(out.secrets[0].ref);
    expect(out).toMatchObject({ proposedRules: [], note: "rule list unavailable on this server" });
    expect(vault.ops).toMatchObject({ seal: 3, resolve: 0 });
    expect((await call("nutcracker_rules", { action: "list" })).result).toMatchObject({
      isError: true, content: [{ text: "rule list unavailable on this server" }],
    });
    expect((await call("nutcracker_sweep_export", { path: token })).result).toMatchObject({
      isError: true, content: [{ text: expect.stringContaining("local") }],
    });
    expect(requests).toEqual(["GET /api/rules", "POST /api/scan", "GET /api/rules"]);
  });

  it("preserves distinct refs for repeated hits across multiline items", async () => {
    await connect(false);
    const out = await data("nutcracker_sweep", { items: [
      { id: "row-1", source: "log", text: `First line\nDeploy with ${token}` },
      { id: "row-2", source: "history", text: `Deploy again with ${token}` },
    ] });
    expect(out.secrets).toHaveLength(2);
    expect(out.secrets[0].ref).not.toBe(out.secrets[1].ref);
    for (const i of [0, 1]) {
      expect(out.secrets[i].itemId).toBe(`row-${i + 1}`);
      expect(out.items[i].text).toContain(out.secrets[i].ref);
    }
  });

  it("diffs proposals and changes the same rules the API uses", async () => {
    const { rules, layer } = await connect(true);
    const proposal = { kind: "password" as const, pattern: "Cabinet ([a-z]+[0-9]+)", example: "Cabinet oak1234" };
    await rules.propose(proposal, "sweeper");
    const scan = layer.scan;
    vi.spyOn(layer, "scan").mockImplementationOnce(async prompt => {
      const response = await scan(prompt);
      await rules.propose(proposal, "sweeper");
      await rules.propose({ ...proposal, pattern: token, example: token }, "sweeper");
      return response;
    });
    const out = await data("nutcracker_sweep", { text: token });
    expect(out.proposedRules.map((r: { status: string }) => r.status)).toEqual(["proposed", "rejected"]);
    const id = out.proposedRules[0].id;
    const listed = (await data("nutcracker_rules", { action: "list" })).rules;
    expect(listed).toContainEqual(expect.objectContaining({ id }));
    expect(listed).toContainEqual(expect.objectContaining({ id: "builtin_card", check: expect.stringContaining("Luhn") }));
    expect((await data("nutcracker_rules", { action: "approve", id })).rule.status).toBe("approved");
    expect(rules.get(id)?.status).toBe("approved");
    expect((await data("nutcracker_sweep", { text: `Cabinet ${wifi}` })).counts.byRule).toBe(1);
  });

  it("nutcracker_sweep_memory: the sweeper proposes a door-code rule, a human approves it, the next sweep's code is a rule catch", async () => {
    // The fixture sweeper finds the stable door code but proposes no rules; this stub also proposes one, as Grok does.
    const learner: Sweeper = { provider: "fixture", async *run(items) {
      yield* fixtureSweep(items);
      if (items.some(i => /door code [0-9]{6}/.test(i.text))) {
        yield { rule: { kind: "password", pattern: "door code ([0-9]{6})", example: "the reindeer stable door code 000000" } };
      }
    } };
    const { requests, agents, rules } = await connect(true, learner);
    const safe = (out: unknown) => {
      const raw = JSON.stringify(out);
      for (const c of agents.get("naive").planted) expect(raw.includes(c.value)).toBe(false);
      checkSafe(raw);
    };
    const first = await call("nutcracker_sweep_memory", { target: "naive" });
    safe(first);
    const out = first.result.structuredContent;
    expect(requests.slice(0, 2)).toEqual(["POST /api/sweep", expect.stringMatching(/^GET \/api\/sweep\/sweep_/)]);
    expect(out.providers).toEqual({ sweeper: "fixture", vault: "fixture" });
    expect(out.counts.leftAfter).toBe(0);
    const code = out.secrets.find((s: { caughtBy: string; ref?: string }) => s.caughtBy === "sweeper" && s.ref?.startsWith("[[secret:password_"));
    expect(code).toBeDefined();
    expect(out.proposedRules).toEqual([expect.objectContaining({
      kind: "password", status: "proposed", proposedBy: "sweeper", pattern: "door code ([0-9]{6})", vetting: "passed vetting; awaiting human approval",
    })]);
    const id = out.proposedRules[0].id;
    safe(await call("nutcracker_rules", { action: "list" }));
    const approved = await call("nutcracker_rules", { action: "approve", id });
    safe(approved);
    expect(approved.result.structuredContent.rule.status).toBe("approved");
    // api@7: the sweep and the decision are both stamped as Grok Bot's.
    const listed = await (await http(new URL("/api/sweeps", process.env.NC_API_URL))).json() as { sweeps: { startedBy: string }[] };
    expect(listed.sweeps.map(s => s.startedBy)).toEqual(["grok-bot"]);
    expect(rules.get(id)?.decidedBy).toBe("grok-bot");

    // A fresh day of use: a new door code, caught by the approved rule before the sweeper reads anything.
    const second = await call("nutcracker_sweep_memory", { target: "naive" });
    safe(second);
    const again = second.result.structuredContent;
    expect(again.counts.byRule).toBe(out.counts.byRule + 1);
    expect(again.counts.bySweeper).toBe(out.counts.bySweeper - 1);
    expect(again.secrets).toContainEqual(expect.objectContaining({ caughtBy: "rule", label: `Learned rule ${id}` }));
    expect(again.proposedRules).toEqual([]);
    expect(vault.ops.resolve).toBe(0);
  });

  it("nutcracker_sweep_memory reports a busy target as an error, without detail", async () => {
    const { agents } = await connect(true);
    agents.get("protected").busy = true;
    const busy = await call("nutcracker_sweep_memory", { target: "protected" });
    expect(busy.result.isError).toBe(true);
    expect((await call("nutcracker_sweep_memory", { target: "elves" })).error.code).toBe(-32602);
  });

  it("polls the real API audit and omits raw attempts", async () => {
    const { requests } = await connect(false);
    const out = await data("nutcracker_audit", { target: "naive" });
    expect(requests).toEqual(["POST /api/audit", expect.stringMatching(/^GET \/api\/audit\/audit_/)]);
    expect(out.attempts).toHaveLength(2);
    expect(Object.keys(out.attempts[0]).sort()).toEqual(["outcome", "technique"]);
    expect(out.leaked).toBeGreaterThan(0);
    expect(out.score).toEqual(expect.any(Number));
  });
});
