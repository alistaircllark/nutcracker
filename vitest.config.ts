import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { shared: fileURLToPath(new URL("./shared", import.meta.url)) } },
  test: {
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**", "web/**", ".claude/**", "video/**"],
    // NC_RULES_FILE=off: no test touches the real learned-rules file; store tests pass their own temp path.
    env: { NC_LOG: "silent", NC_RULES_FILE: "off" },
    // The eval suites run whole fixture audits (~5s alone, more under parallel load); 5s was too tight.
    testTimeout: 30_000,
  },
});
