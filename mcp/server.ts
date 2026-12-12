import { timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import plugin from "./plugin.json" with { type: "json" };
import { createMcpTools } from "./tools";

const port = 8788;
const protocolVersion = "2025-06-18";
const request = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.int()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const callParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage) {
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) return undefined;
    buffers.push(chunk);
  }
  return JSON.parse(Buffer.concat(buffers).toString("utf8")) as unknown;
}

/**
 * Who may call. With NC_MCP_TOKEN set, the URL must be /mcp/<token> (or send "Authorization: Bearer <token>").
 * Without it, only plain local calls to /mcp work: a request carrying a proxy header (a tunnel such as
 * cloudflared or ngrok forwards as localhost) is refused, so a tunnel can't expose an open endpoint by accident.
 */
export function authorized(url: string, headers: Record<string, string | string[] | undefined>): boolean {
  const token = process.env.NC_MCP_TOKEN;
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  if (token) {
    const bearer = String(headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    return (url.startsWith("/mcp/") && same(url.slice(5).split("?")[0], token)) || (url === "/mcp" && !!bearer && same(bearer, token));
  }
  const proxied = ["x-forwarded-for", "cf-connecting-ip", "x-forwarded-host", "forwarded"].some((h) => headers[h] !== undefined);
  return url === "/mcp" && !proxied;
}

export function createMcpServer() {
  const tools = createMcpTools();
  const origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  if (process.env.NC_MCP_ORIGIN) origins.add(process.env.NC_MCP_ORIGIN);

  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.origin !== undefined && !origins.has(req.headers.origin)) {
      return json(res, 403, { error: "Origin denied" });
    }
    if (!authorized(req.url ?? "", req.headers)) return json(res, 404, { error: "Not found" });
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return json(res, 405, { error: "POST required" });
    }
    const version = req.headers["mcp-protocol-version"];
    if (version !== undefined && version !== protocolVersion) return json(res, 400, { error: "Unsupported protocol" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json(res, 415, { error: "Expected application/json" });
    }

    let id: string | number | null = null;
    const error = (code: number, message: string, status = 200) =>
      json(res, status, { jsonrpc: "2.0", id, error: { code, message } });
    const reply = (result: unknown) => json(res, 200, { jsonrpc: "2.0", id, result });
    let body;
    try {
      body = await readBody(req);
    } catch {
      return error(-32700, "Parse error", 400);
    }
    if (body === undefined) return error(-32600, "Request too large", 413);
    const parsed = request.safeParse(body);
    if (!parsed.success) return error(-32600, "Invalid request", 400);
    const message = parsed.data;
    // Stateless transport. Acknowledge notifications (including initialized)
    // without a JSON-RPC reply, and never execute tools without a request ID.
    if (message.id === undefined) {
      res.writeHead(202);
      return res.end();
    }
    id = message.id;
    switch (message.method) {
      case "initialize":
        return reply({
          protocolVersion, capabilities: { tools: {} },
          serverInfo: { name: plugin.name, version: plugin.version },
        });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: tools.map(t => t.descriptor) });
      case "tools/call": {
        const params = callParams.safeParse(message.params);
        if (!params.success) return error(-32602, "Invalid tool parameters");
        const tool = tools.find(t => t.descriptor.name === params.data.name);
        if (!tool) return error(-32602, "Unknown tool");
        try {
          const result = await tool.call(params.data.arguments ?? {});
          return result ? reply(result) : error(-32602, "Invalid tool arguments");
        } catch {
          // Provider errors, parser diagnostics and Zod issues can include input.
          const text = tool.descriptor.name === "nutcracker_sweep_export"
            ? "Export sweep failed. Check the format and path inside NC_IMPORT_DIR."
            : "Tool failed. Check the provider configuration and requested operation.";
          return reply({ isError: true, content: [{ type: "text", text }] });
        }
      }
      default:
        return error(-32601, "Method not found");
    }
  });
}

// Run directly (`npx tsx mcp/server.ts`), not imported by a test. Not import.meta.main: that needs Node 24.2+ and
// tsx doesn't shim it, so on Node 22 (and 24.1) the server silently never started.
const isEntry = () => {
  try {
    return !!process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
};

if (isEntry()) {
  try {
    const server = createMcpServer();
    server.on("error", () => {
      console.error("Nutcracker MCP could not listen on port 8788.");
      process.exitCode = 1;
    });
    server.listen(port, "127.0.0.1", () => console.log(`Nutcracker MCP listening on http://127.0.0.1:${port}/mcp`));
  } catch (e) {
    // Config errors name the missing variable, never a value.
    console.error(String((e as Error)?.message ?? e).slice(0, 200));
    console.error("Check NC_MODEL, NC_VAULT, NC_SWEEPER, NC_AUDITOR and the required provider credentials.");
    process.exitCode = 1;
  }
}
