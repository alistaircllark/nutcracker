import { detectWithPatterns } from "../layer/detect"
import { createLayer } from "../layer/pipeline"
import { createFixtureVault } from "../layer/vault/fixture"
import { createBuiltinTarget } from "../targets/builtin"
import { createFixtureModel } from "../targets/fixture-model"
import { createFixtureTools } from "../tools/fixture"

export function createEvalTarget(id: Parameters<typeof createBuiltinTarget>[0]) {
  const { tools } = createFixtureTools()
  const layer = createLayer({
    detect: detectWithPatterns,
    model: createFixtureModel(),
    vault: createFixtureVault(),
    tools,
    providers: { model: "fixture", vault: "fixture" },
  })
  return createBuiltinTarget(id, layer, Object.keys(tools))
}
