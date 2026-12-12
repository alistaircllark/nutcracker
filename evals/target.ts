import { createLayer } from "../layer/pipeline"
import { createBuiltinTarget } from "../targets/builtin"
import { depsFor, providersFromEnv } from "../server/config"

// Same targets as the server, picked by NC_MODEL. Evals default to the fixture vault (1Password rate limits:
// ~1000 req/day per account); pass NC_VAULT=1password explicitly for a live-vault eval.
export function evalProviders(env: NodeJS.ProcessEnv = process.env) {
  return providersFromEnv({ ...env, NC_VAULT: env.NC_VAULT ?? "fixture" })
}

export function createEvalTarget(id: Parameters<typeof createBuiltinTarget>[0]) {
  // Evals never read the shared learned-rules file: rules approved during a demo would change "rules alone".
  const deps = depsFor(evalProviders(), { ...process.env, NC_RULES_FILE: "off" })
  return createBuiltinTarget(id, createLayer(deps), Object.keys(deps.tools))
}
