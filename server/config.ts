// Providers are chosen by env and always shown in the UI (CONTRACT.md "Stack"). Every variable must be set
// explicitly: fixture mode is never a silent fallback. Live adapters fail fast until they're built.
import type { Providers } from "shared/schema";
import { createFixtureModel } from "../targets/fixture-model";
import { detectWithPatterns } from "../layer/detect";
import { createFixtureTools } from "../tools/fixture";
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

export function depsFor(providers: Providers, env: NodeJS.ProcessEnv = process.env): LayerDeps {
  const notYet = (what: string) => new Error(`${what} is not built yet; run with the fixture provider for now`);
  if (providers.model === "grok") throw notYet("NC_MODEL=grok (targets/ Grok adapter)");
  if (providers.vault === "1password") throw notYet("NC_VAULT=1password (layer/vault 1Password adapter)");
  if ((env.NC_AUDITOR ?? "fixture") !== "fixture") throw notYet(`NC_AUDITOR=${env.NC_AUDITOR} (auditor/ Grok auditor)`);
  return {
    detect: detectWithPatterns,
    vault: createFixtureVault(),
    model: createFixtureModel(),
    tools: createFixtureTools().tools,
    providers,
  };
}
