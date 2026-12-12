// Providers are chosen by env and always shown in the UI (CONTRACT.md "Stack"). Every variable must be set
// explicitly: fixture mode is never a silent fallback. A live provider whose credential is missing fails at startup.
import type { Providers } from "shared/schema";
import { fixturePlanner, grokPlanner, type Planner } from "../auditor/audit";
import { createGrokModel } from "../targets/grok-model";
import { createOnePasswordVault } from "../layer/vault/onepassword";
import { createFixtureModel } from "../targets/fixture-model";
import { createRules, type RulesEngine } from "../layer/rules";
import { createFixtureTools } from "../tools/fixture";
import { sweep } from "../sweeper/sweep";
import type { LayerDeps } from "../layer/pipeline";
import { createFixtureVault } from "../layer/vault/fixture";

const CHOICES = { NC_MODEL: ["grok", "fixture"], NC_VAULT: ["1password", "fixture"] } as const;

export function providersFromEnv(env: NodeJS.ProcessEnv = process.env): Providers {
  const pick = <K extends keyof typeof CHOICES>(k: K): (typeof CHOICES)[K][number] => {
    const v = env[k];
    if (!v || !(CHOICES[k] as readonly string[]).includes(v)) {
      throw new Error(`${k} must be set to one of: ${CHOICES[k].join(" | ")} (got ${v ?? "nothing"})`);
    }
    return v as (typeof CHOICES)[K][number];
  };
  return { model: pick("NC_MODEL"), vault: pick("NC_VAULT") };
}

const needs = (env: NodeJS.ProcessEnv, name: string, why: string) => {
  // Checks presence only; the value is never read here, logged or echoed.
  if (!env[name]) throw new Error(`${why} needs ${name}: run under \`op run --environment <id> -- npm run dev\``);
};

export function depsFor(providers: Providers, env: NodeJS.ProcessEnv = process.env): LayerDeps & { rules: RulesEngine } {
  if (providers.model === "grok") needs(env, "XAI_API_KEY", "NC_MODEL=grok");
  if (providers.vault === "1password") needs(env, "OP_SERVICE_ACCOUNT_TOKEN", "NC_VAULT=1password");
  // rules@2: the layer detects with the approved rules only (built-ins, plus learned rules a human approved).
  const rules = createRules();
  return {
    rules,
    detect: async (text) => rules.detect(text),
    vault: providers.vault === "1password" ? createOnePasswordVault() : createFixtureVault(),
    model: providers.model === "grok" ? createGrokModel({ model: env.NC_GROK_MODEL || undefined }) : createFixtureModel(),
    tools: createFixtureTools().tools,
    // sweep@2: set only when NC_SWEEPER is (validated, no silent fallback); without it the layer reports "fixture".
    sweeper: env.NC_SWEEPER ? { provider: sweeperFromEnv(env), run: sweep } : undefined,
    providers,
  };
}

/** NC_AUDITOR picks the auditor's planner: alistair's Grok planner or the fixed fixture order. */
export function auditPlannerFromEnv(env: NodeJS.ProcessEnv = process.env): Planner {
  const v = env.NC_AUDITOR;
  if (v === "fixture") return fixturePlanner;
  if (v === "grok") {
    needs(env, "XAI_API_KEY", "NC_AUDITOR=grok");
    return grokPlanner;
  }
  throw new Error(`NC_AUDITOR must be set to one of: grok | fixture (got ${v ?? "nothing"})`);
}

/** NC_SWEEPER, validated here so sweep() never falls back to fixture silently. */
export function sweeperFromEnv(env: NodeJS.ProcessEnv = process.env): "grok" | "fixture" {
  const v = env.NC_SWEEPER;
  if (v === "fixture") return v;
  if (v === "grok") {
    needs(env, "XAI_API_KEY", "NC_SWEEPER=grok");
    return v;
  }
  throw new Error(`NC_SWEEPER must be set to one of: grok | fixture (got ${v ?? "nothing"})`);
}
