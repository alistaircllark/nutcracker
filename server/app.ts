// api@1 and audit@1 routes. Every response is Cache-Control: no-store. Request bodies are never logged.
import { Hono } from "hono";
import { AuditRequest, DemoRequest, RunRequest, ScanRequest } from "shared/schema";
import type { z } from "zod";
import { type Layer, LayerError } from "../layer/pipeline";
import type { Audits } from "./audits";
import { log } from "./log";

export function createApp(layer: Layer, audits: Audits) {
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.onError((err, c) => {
    if (err instanceof LayerError) return c.json({ error: err.message }, err.status);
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
  app.post("/api/demo", async (c) => {
    await body(c.req.raw, DemoRequest);
    await audits.settle();
    audits.clear();
    try {
      await layer.reset();
    } catch {
      throw new LayerError(503, "reset cleared local state, but purging vault items failed");
    }
    return c.json({ ok: true as const });
  });

  return app;
}
