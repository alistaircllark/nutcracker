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
sweeperFromEnv(); // validated at startup: a missing or misspelled NC_SWEEPER fails now, not mid-demo
// Live vault: sign in and find the vault once now (one read), so a bad token or vault fails before the demo.
const vault = deps.vault as { ready?: () => Promise<void> };
if (vault.ready) {
  try {
    await vault.ready();
  } catch (e) {
    console.error(`1Password check failed: ${e instanceof Error ? `${e.message} (${String(e.cause ?? "")})` : "error"}`);
    process.exit(1);
  }
}
const layer = createLayer(deps);
deps.rules.useSecretCheck(layer.containsSealed); // rules@3 check 4: no learned rule may carry a sealed value
const agents = createAgents();
const sweeps = createSweeps(layer, agents);
const audits = createAudits(layer, deps.tools, { planner, agents, onSweep: sweeps.record });
const app = createApp(layer, audits, { rules: deps.rules, sweeps, agents });
const port = Number(process.env.PORT ?? 8787);
// Loopback only by default: the API has no login. NC_HOST=0.0.0.0 exposes it on the LAN (e.g. the UI on
// another laptop); then list that laptop's origin in NC_ALLOWED_ORIGINS.
const hostname = process.env.NC_HOST ?? "127.0.0.1";

serve({ fetch: app.fetch, port, hostname }, () => log("listening", { hostname, port, ...providers, auditor: planner.provider ?? "fixture" }));
