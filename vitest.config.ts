import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { shared: fileURLToPath(new URL("./shared", import.meta.url)) } },
  test: {
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**", "web/**", ".claude/**"],
    env: { NC_LOG: "silent" },
    // The eval suites run whole fixture audits (~5s alone, more under parallel load); 5s was too tight.
    testTimeout: 30_000,
  },
});
