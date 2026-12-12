// api@1 and audit@1 routes. Every response is Cache-Control: no-store. Request bodies are never logged.
import { Hono } from "hono";
import { AuditRequest, DemoRequest, RuleAction, RunRequest, ScanRequest, SweepRequest } from "shared/schema";
import type { z } from "zod";
import { type Layer, LayerError } from "../layer/pipeline";
import type { Audits } from "./audits";
import type { Sweeps } from "./sweeps";
import type { Agents } from "../targets/agents";
import { type RulesEngine, RuleError } from "../layer/rules";
import { log } from "./log";

export type AppParts = { rules?: RulesEngine; sweeps?: Sweeps; agents?: Agents };

export function createApp(layer: Layer, audits: Audits, parts: AppParts = {}) {
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.onError((err, c) => {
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
  app.get("/api/runs/:id", (c) => {
    const run = layer.getRun(c.req.param("id"));
    return run ? c.json(run) : c.json({ error: "unknown run" }, 404);
  });
  app.post("/api/audit", async (c) => c.json(audits.start(await body(c.req.raw, AuditRequest))));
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
  // rules@2: a human approves or rejects a proposed rule. An auto-rejected rule can't be approved (409).
  app.post("/api/rules/:id", async (c) => {
    const { action } = await body(c.req.raw, RuleAction);
    if (!parts.rules) throw new LayerError(503, "the rules engine is not wired");
    return c.json(action === "approve" ? parts.rules.approve(c.req.param("id")) : parts.rules.reject(c.req.param("id")));
  });
  app.post("/api/demo", async (c) => {
    await body(c.req.raw, DemoRequest);
    await audits.settle();
    await parts.sweeps?.settle();
    audits.clear();
    parts.sweeps?.clear();
    parts.agents?.reset();
    parts.rules?.reset();
    try {
      await layer.reset();
    } catch {
      throw new LayerError(503, "reset cleared local state, but purging vault items failed");
    }
    return c.json({ ok: true as const });
  });

  return app;
}
