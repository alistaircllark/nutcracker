import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { createAudits } from "./audits";
import { auditPlannerFromEnv, depsFor, providersFromEnv, sweeperFromEnv } from "./config";
import { createSweeps } from "./sweeps";
import { createAgents } from "../targets/agents";
import { createLayer } from "../layer/pipeline";
import { log } from "./log";

const providers = providersFromEnv();
sweeperFromEnv(); // NC_SWEEPER must be explicit at startup
const deps = depsFor(providers);
const planner = auditPlannerFromEnv();
const layer = createLayer(deps);
deps.rules.useSecretCheck(layer.containsSealed); // rules@2 check 4: no learned rule may carry a sealed value
const agents = createAgents();
const sweeps = createSweeps(layer, agents);
const audits = createAudits(layer, deps.tools, { planner, agents, onSweep: sweeps.record });
const app = createApp(layer, audits, { rules: deps.rules, sweeps, agents });
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: app.fetch, port }, () => log("listening", { port, ...providers, auditor: planner.provider ?? "fixture" }));
