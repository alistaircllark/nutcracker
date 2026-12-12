import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { createAudits } from "./audits";
import { auditPlannerFromEnv, depsFor, providersFromEnv } from "./config";
import { createLayer } from "../layer/pipeline";
import { log } from "./log";

const providers = providersFromEnv();
const deps = depsFor(providers);
const planner = auditPlannerFromEnv();
const layer = createLayer(deps);
deps.rules.useSecretCheck(layer.containsSealed); // rules@2 check 4: no learned rule may carry a sealed value
const app = createApp(layer, createAudits(layer, deps.tools, { planner }), { rules: deps.rules });
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: app.fetch, port }, () => log("listening", { port, ...providers, auditor: planner.provider ?? "fixture" }));
