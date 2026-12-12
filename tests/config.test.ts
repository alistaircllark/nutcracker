// Provider selection: explicit env only, live providers need their credential present, no silent fallback.
import { describe, expect, it } from "vitest";
import { auditPlannerFromEnv, depsFor, providersFromEnv, sweeperFromEnv } from "../server/config";

describe("server/config", () => {
  it("requires every provider variable explicitly", () => {
    expect(() => providersFromEnv({})).toThrow(/NC_MODEL must be set/);
    expect(() => auditPlannerFromEnv({})).toThrow(/NC_AUDITOR must be set/);
    expect(() => sweeperFromEnv({ NC_SWEEPER: "gpt" })).toThrow(/NC_SWEEPER must be set/);
  });

  it("fails at startup when a live provider's credential is missing, naming only the variable", () => {
    expect(() => depsFor({ model: "grok", vault: "fixture" }, {})).toThrow(/NC_MODEL=grok needs XAI_API_KEY/);
    expect(() => depsFor({ model: "fixture", vault: "1password" }, {})).toThrow(/NC_VAULT=1password needs OP_SERVICE_ACCOUNT_TOKEN/);
    expect(() => auditPlannerFromEnv({ NC_AUDITOR: "grok" })).toThrow(/needs XAI_API_KEY/);
    expect(() => sweeperFromEnv({ NC_SWEEPER: "grok" })).toThrow(/needs XAI_API_KEY/);
  });

  it("builds live adapters without calling out when credentials are present", () => {
    const env = { XAI_API_KEY: "test-not-real", OP_SERVICE_ACCOUNT_TOKEN: "test-not-real" };
    const deps = depsFor({ model: "grok", vault: "1password" }, env);
    expect(deps.providers).toEqual({ model: "grok", vault: "1password" });
    expect(auditPlannerFromEnv({ ...env, NC_AUDITOR: "grok" }).provider).toBe("grok");
    expect(sweeperFromEnv({ ...env, NC_SWEEPER: "fixture" })).toBe("fixture");
  });
});
