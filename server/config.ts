// Providers are chosen by env and always shown in the UI (CONTRACT.md "Stack"). Every variable must be set
// explicitly: fixture mode is never a silent fallback. A live provider whose credential is missing fails at startup.
import { join, resolve } from "node:path";
import { Providers } from "shared/schema";
import { fixturePlanner, grokPlanner, type Planner } from "../auditor/audit";
import { createGrokModel } from "../targets/grok-model";
import { BUDGET_FILE, createOnePasswordVault } from "../layer/vault/onepassword";
import { createCompliantModel } from "../targets/compliant-model";
import { createFixtureModel } from "../targets/fixture-model";
import { createRules, type RulesEngine } from "../layer/rules";
import { createFixtureTools } from "../tools/fixture";
import { sweep } from "../sweeper/sweep";
import type { LayerDeps } from "../layer/pipeline";
import { createFixtureVault } from "../layer/vault/fixture";

const CHOICES = { NC_MODEL: Providers.shape.model.options, NC_VAULT: Providers.shape.vault.options } as const;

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
  // rules@3: the layer detects with the approved rules only (built-ins, plus learned rules a human approved). The
  // learned rules live in one file shared by every process (the API and the MCP server), so they survive restarts.
  const rules = createRules({ store: rulesFileFromEnv(env) });
  return {
    rules,
    detect: async (text) => rules.detect(text),
    vault: providers.vault === "1password" ? createOnePasswordVault({ budgetFile: BUDGET_FILE }) : createFixtureVault(),
    model: providers.model === "grok" ? createGrokModel({ model: env.NC_GROK_MODEL || undefined })
      : providers.model === "compliant" ? createCompliantModel() : createFixtureModel(),
    tools: createFixtureTools().tools,
    // sweep@2: set only when NC_SWEEPER is (validated, no silent fallback); without it the layer reports "fixture".
    sweeper: env.NC_SWEEPER ? { provider: sweeperFromEnv(env), run: sweep } : undefined,
    providers,
    maxModelCalls: maxModelCallsFromEnv(env),
  };
}

/** The shared learned-rules file: the repo's .nutcracker/rules.json (gitignored), whatever the process's cwd. */
export const RULES_FILE = join(import.meta.dirname, "../.nutcracker/rules.json");

/** NC_RULES_FILE: a path (relative to the cwd), or "off" for memory-only rules (tests and ./check set it). */
export function rulesFileFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env.NC_RULES_FILE;
  if (v === "off") return undefined;
  return v ? resolve(v) : RULES_FILE;
}

/** NC_MAX_MODEL_CALLS: the per-run runaway guard (default 20, 1–100). Not a cost limit. */
export function maxModelCallsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.NC_MAX_MODEL_CALLS;
  if (v === undefined || v === "") return 20;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error(`NC_MAX_MODEL_CALLS must be an integer from 1 to 100 (got ${v})`);
  return n;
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
