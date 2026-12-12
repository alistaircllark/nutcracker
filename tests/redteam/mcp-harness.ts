// Red-team harness: the MCP server in-process on an ephemeral port, fixture providers only (never 8787/8788).
import { once } from "node:events";
import { afterEach, beforeEach, vi } from "vitest";
import * as fixture from "../../layer/vault/fixture";
import { createMcpServer } from "../../mcp/server";

export const http = globalThis.fetch;
export const ctx: { server?: ReturnType<typeof createMcpServer>; url: string; vault?: fixture.FixtureVault } = { url: "" };

export async function start() {
  ctx.server = createMcpServer();
  ctx.server.listen(0, "127.0.0.1");
  await once(ctx.server, "listening");
  ctx.url = `http://127.0.0.1:${(ctx.server.address() as { port: number }).port}/mcp`;
}

export function useFixtureServer(extra: Record<string, string> = {}) {
  beforeEach(async () => {
    for (const n of ["NC_MODEL", "NC_VAULT", "NC_AUDITOR", "NC_SWEEPER"]) vi.stubEnv(n, "fixture");
    vi.stubEnv("NC_RULES_FILE", "off");
    vi.stubEnv("NC_MCP_BACKEND", undefined);
    vi.stubEnv("NC_MCP_TOKEN", undefined);
    for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
    ctx.vault = fixture.createFixtureVault();
    vi.spyOn(fixture, "createFixtureVault").mockReturnValue(ctx.vault);
  });
  afterEach(() => {
    ctx.server?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
}

/** tools/call over real HTTP; returns the raw response text and the parsed body. */
export async function call(name: string, args: object) {
  const res = await http(ctx.url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const raw = await res.text();
  return { raw, body: JSON.parse(raw) };
}
