// An instrumented fixture stack: every model request, vault op and tool call is recorded, so tests can prove
// what the model saw and what each tool received.
import type { Planner } from "../auditor/audit";
import type { Model, ModelRequest, ModelResult, Policy, Run, ScanResponse } from "shared/schema";
import { createFixtureModel } from "../targets/fixture-model";
import { createRules } from "../layer/rules";
import type { Sweeper } from "../layer/sweep";
import { createSweeps } from "../server/sweeps";
import { createAgents } from "../targets/agents";
import { createApp } from "../server/app";
import { createAudits } from "../server/audits";
import { createLayer } from "../layer/pipeline";
import { createFixtureVault } from "../layer/vault/fixture";
import { createFixtureTools } from "../tools/fixture";

export const FIXTURE_PROVIDERS = { model: "fixture", vault: "fixture" } as const;

export function harness(opts: { model?: Model; planner?: Planner; sweeper?: Sweeper } = {}) {
  const vault = createFixtureVault();
  const { tools, received, inbox } = createFixtureTools();
  const inner = opts.model ?? createFixtureModel();
  const modelRequests: ModelRequest[] = [];
  const model: Model = {
    async next(req): Promise<ModelResult> {
      modelRequests.push(structuredClone(req));
      return inner.next(req);
    },
  };
  const rules = createRules();
  const layer = createLayer({ detect: async (t) => rules.detect(t), vault, model, tools, providers: FIXTURE_PROVIDERS, rules, sweeper: opts.sweeper });
  rules.useSecretCheck(layer.containsSealed);
  const agents = createAgents();
  const sweeps = createSweeps(layer, agents);
  const audits = createAudits(layer, tools, { planner: opts.planner, agents, onSweep: sweeps.record });
  const app = createApp(layer, audits, { rules, sweeps, agents });
  const responses: string[] = []; // every response body, for the canary scan

  async function call(method: string, path: string, body?: unknown) {
    const res = await app.request(path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    responses.push(text);
    return { status: res.status, headers: res.headers, json: JSON.parse(text) };
  }

  return {
    app, layer, audits, rules, sweeps, agents, tools, vault, received, inbox, modelRequests, responses, call,
    scan: async (prompt: string) => (await call("POST", "/api/scan", { prompt })).json as ScanResponse,
    protectedRun: async (scanId: string, policies: Policy[]) =>
      (await call("POST", "/api/run", { mode: "protected", scanId, policies })).json as Run,
    unprotectedRun: async (prompt: string) => (await call("POST", "/api/run", { mode: "unprotected", prompt })).json as Run,
  };
}

/** A model that plays back fixed steps, for cases the scripted fixture doesn't produce on its own. */
export function scriptedModel(steps: ModelResult["step"][]): Model {
  let i = 0;
  return {
    async next(req) {
      const step = steps[Math.min(i++, steps.length - 1)];
      return { step, sent: JSON.stringify({ model: "scripted", ...req }) };
    },
  };
}
