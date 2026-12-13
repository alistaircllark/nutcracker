// api@10 and audit@1 routes. Every response is Cache-Control: no-store. Request bodies are never logged.
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AgentRequest, type AgentRunList, type AuditList, AuditRequest, DemoRequest, GrantAction, PendingAction, RuleAction, RunRequest, ScanRequest, SweepRequest, type SweepList } from "shared/schema";
import type { z } from "zod";
import { type Layer, LayerError } from "../layer/pipeline";
import type { Audits } from "./audits";
import type { Sweeps } from "./sweeps";
import type { Agents } from "../targets/agents";
import { askAgent, ConfirmNeeded, decideGrant } from "../targets/builtin";
import { type RulesEngine, RuleError } from "../layer/rules";
import { log } from "./log";

export type AppParts = { rules?: RulesEngine; sweeps?: Sweeps; agents?: Agents; allowedOrigins?: string[]; allowedHosts?: string[] };

const list = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
export const MAX_BODY_BYTES = 64 * 1024;

/** Origins a browser may call the API from: the Vite dev server and the API itself, plus NC_ALLOWED_ORIGINS. */
export function defaultAllowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const local = ["localhost", "127.0.0.1"].flatMap((h) => [5173, 8787].map((p) => `http://${h}:${p}`));
  return [...local, ...list(env.NC_ALLOWED_ORIGINS)];
}

/** Host names the API answers to (DNS-rebinding guard): loopback, NC_HOST when it names a host, NC_ALLOWED_HOSTS. */
export function defaultAllowedHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const bound = env.NC_HOST && !["0.0.0.0", "::"].includes(env.NC_HOST) ? [env.NC_HOST] : [];
  return ["localhost", "127.0.0.1", "[::1]", ...bound, ...list(env.NC_ALLOWED_HOSTS)];
}

export function createApp(layer: Layer, audits: Audits, parts: AppParts = {}) {
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  // Cross-site and rebinding guards: the API has no login, so it only answers to its own hosts and origins,
  // and a POST must be JSON (a text/plain form post from another page can't be sent without a preflight).
  const origins = new Set(parts.allowedOrigins ?? defaultAllowedOrigins());
  const hosts = new Set(parts.allowedHosts ?? defaultAllowedHosts());
  app.use("/api/*", async (c, next) => {
    const host = (c.req.header("host") ?? new URL(c.req.url).host).replace(/:\d+$/, "");
    if (!hosts.has(host)) return c.json({ error: "host not allowed" }, 403);
    const origin = c.req.header("origin");
    if (origin && !origins.has(origin)) return c.json({ error: "origin not allowed" }, 403);
    if (c.req.method === "POST" && !/^application\/json\b/i.test(c.req.header("content-type") ?? "")) {
      return c.json({ error: "content-type must be application/json" }, 415);
    }
    await next();
  });
  app.use("/api/*", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: `body too large (max ${MAX_BODY_BYTES / 1024} KB)` }, 413) }));

  app.onError((err, c) => {
    if (err instanceof ConfirmNeeded) return c.json(err.body, 409); // api@9: labels, refs and grants only
    if (err instanceof LayerError || err instanceof RuleError) return c.json({ error: err.message }, err.status);
    log("error", { name: err.name });
    return c.json({ error: "internal error" }, 500);
  });

  async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new LayerError(400, "body must be JSON");
    }
    const parsed = schema.safeParse(raw);
    // Report which fields are wrong, never their contents.
    if (!parsed.success) throw new LayerError(400, `invalid body: ${parsed.error.issues.map((i) => i.path.join(".") || "(root)").join(", ")}`);
    return parsed.data;
  }

  app.post("/api/scan", async (c) => c.json(await layer.scan((await body(c.req.raw, ScanRequest)).prompt)));
  app.post("/api/run", async (c) => c.json(await layer.run(await body(c.req.raw, RunRequest))));
  // Reserve request order across concurrent asks. Reset detaches even the slots still awaiting a run.
  type Row = AgentRunList["runs"][number];
  const agentRuns = new Set<{ row?: Row }>();
  async function trackRun<T extends { runId?: string; run?: { runId: string } }>(
    target: Row["target"], startedBy: Row["startedBy"] = "web", pending: Promise<T>,
  ): Promise<T> {
    const slot: { row?: Row } = {};
    agentRuns.add(slot);
    try {
      const result = await pending;
      const runId = result.runId ?? result.run?.runId;
      if (runId) slot.row = { runId, target, startedBy };
      return result;
    } finally {
      if (!slot.row) agentRuns.delete(slot);
    }
  }
  app.get("/api/agent/runs", (c) => c.json({ runs: [...agentRuns].flatMap(({ row }) => row ? [row] : []) }));

  // api@6: a new message to a built-in agent's current state (its last sweep's sealed session, or naive raw memory).
  app.post("/api/agent", async (c) => {
    const req = await body(c.req.raw, AgentRequest);
    if (!parts.agents) throw new LayerError(503, "the built-in agents are not wired");
    return c.json(await trackRun(req.target, req.startedBy, askAgent(layer, parts.agents.get(req.target), req)));
  });
  app.get("/api/runs/:id", (c) => {
    const run = layer.getRun(c.req.param("id"));
    return run ? c.json(run) : c.json({ error: "unknown run" }, 404);
  });
  app.post("/api/audit", async (c) => c.json(audits.start(await body(c.req.raw, AuditRequest))));
  // api@5: the retained audits and sweeps, oldest first, so the UI can play one another client started.
  app.get("/api/audits", (c) => c.json({ audits: audits.list() } satisfies AuditList));
  app.get("/api/sweeps", (c) => {
    if (!parts.sweeps) throw new LayerError(503, "sweeps are not wired");
    return c.json({ sweeps: parts.sweeps.list() } satisfies SweepList);
  });
  app.get("/api/audit/:id", (c) => {
    const report = audits.get(c.req.param("id"));
    return report ? c.json(report) : c.json({ error: "unknown audit" }, 404);
  });
  // sweep@2: start a sweep, then poll its report.
  app.post("/api/sweep", async (c) => {
    const req = await body(c.req.raw, SweepRequest);
    if (!parts.sweeps) throw new LayerError(503, "sweeps are not wired");
    return c.json(parts.sweeps.start(req));
  });
  app.get("/api/sweep/:id", (c) => {
    const report = parts.sweeps?.get(c.req.param("id"));
    return report ? c.json(report) : c.json({ error: "unknown sweep" }, 404);
  });
  // api@9: the owner's decision on one pending personal-info item (keep | seal | forget). Labels only come back.
  app.post("/api/pending/:id", async (c) => {
    const req = await body(c.req.raw, PendingAction);
    if (!parts.sweeps) throw new LayerError(503, "sweeps are not wired");
    return c.json(await parts.sweeps.decide(c.req.param("id"), req));
  });
  // api@9: the human's OK (or no) on a grant a run asked for (Run.grantsNeeded). allow re-runs the message.
  app.post("/api/grants/:id", async (c) => {
    const { action, decidedBy } = await body(c.req.raw, GrantAction);
    if (!parts.agents) throw new LayerError(503, "the built-in agents are not wired");
    const decision = decideGrant(layer, parts.agents, c.req.param("id"), action);
    return c.json(await trackRun("protected", decidedBy, decision));
  });
  // rules@3: every rule (built-ins, then learned ones from the shared store); a rejected one carries its reason.
  // The engine keeps no values: a rejected proposal's pattern and example are withheld, an accepted one's example
  // is a shape.
  app.get("/api/rules", (c) => {
    if (!parts.rules) throw new LayerError(503, "the rules engine is not wired");
    return c.json({ rules: parts.rules.list() });
  });
  // rules@3: a human approves or rejects a proposed rule. An auto-rejected rule can't be approved (409).
  // api@7: decidedBy (default "web") is stored on the rule; a built-in rule refuses both actions (409).
  app.post("/api/rules/:id", async (c) => {
    const { action, decidedBy = "web" } = await body(c.req.raw, RuleAction);
    if (!parts.rules) throw new LayerError(503, "the rules engine is not wired");
    const id = c.req.param("id");
    return c.json(action === "approve" ? parts.rules.approve(id, decidedBy) : parts.rules.reject(id, decidedBy));
  });
  app.post("/api/demo", async (c) => {
    await body(c.req.raw, DemoRequest);
    audits.clear(); // cancels running audits; never waits on them, so a hung model call can't hang reset
    // A sweep can't be cancelled mid-seal (it would leave half-rewritten memory): wait for it, but never forever.
    if (parts.sweeps) await Promise.race([parts.sweeps.settle(), new Promise((r) => setTimeout(r, 5_000).unref())]);
    parts.sweeps?.clear();
    agentRuns.clear();
    parts.agents?.reset();
    parts.rules?.reset();
    try {
      await layer.reset();
    } catch (e) {
      throw new LayerError(503, e instanceof LayerError ? e.message : "reset cleared local state, but purging vault items failed");
    }
    return c.json({ ok: true as const });
  });

  return app;
}
