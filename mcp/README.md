# Nutcracker for Grok Bot

This directory is the plugin root. The [Agent Plugins manifest](https://agent-plugins.org/plugin-authors/manifest) identifies Nutcracker. Clients discover `skills/nutcracker/SKILL.md` and the [remote server configuration](https://agent-plugins.org/plugin-authors/mcp-servers) in `mcp.json` at their standard locations. The TypeScript service runs separately from the plugin and imports code from the full Nutcracker checkout.

## Presenting laptop

Start the web app and API first (for fixtures, run `npm run dev` from the repo root). In another terminal on the same laptop run

```sh
NC_MCP_BACKEND=api NC_API_URL=http://127.0.0.1:8787 npx tsx mcp/server.ts
```

This uses the default API address. MCP listens on loopback port 8788 and uses the API’s providers, vault and rule state. Only point `NC_API_URL` at a trusted server. The scan sends the supplied text there, joining items with newlines and keeping item IDs on the MCP side. For tunnels, set `NC_MCP_TOKEN` as described below.

API sweeps use `/api/scan`, so the returned `sweepId` is a scan ID. The current scan route skips rule proposals. When rule listing is available, MCP reports new proposed or rejected IDs observed during the scan, which may include concurrent activity. Older servers return a note on scans and an error on list. Approve and reject still use the API. Export sweeps require local mode. API audits use the server’s attempt limit regardless of `maxAttempts` and poll once a second for up to 180 seconds. An outcome of `not_leaked` means the report supplied no more specific result.

## Run locally

`NC_MCP_BACKEND=local` is the default. The provider settings and process-local rule behavior below apply to this mode.

Use the repo's Node.js toolchain (tested with Node 26). From the repository root, install the existing dependencies with `npm install` if needed, then run

```sh
NC_MODEL=fixture NC_VAULT=fixture NC_SWEEPER=fixture NC_AUDITOR=fixture \
  NC_IMPORT_DIR="$PWD/sweeper/import/fixtures" npx tsx mcp/server.ts
```

This starts a separate loopback process on `http://127.0.0.1:8788/mcp`. The web server on 8787 is optional. All four provider switches are required. Fixture mode uses in-memory storage, deterministic detection and a scripted agent and auditor. No keys or network calls are needed for the fixtures.

For a live rehearsal, inject credentials using your 1Password environment. Use synthetic inputs only.

```sh
NC_MODEL=grok NC_VAULT=1password NC_SWEEPER=grok NC_AUDITOR=grok \
  NC_IMPORT_DIR="$PWD/sweeper/import/fixtures" \
  op run --environment <environment-id> -- npx tsx mcp/server.ts
```

Replace `<environment-id>` before running. The shared server configuration checks for `XAI_API_KEY` for Grok and `OP_SERVICE_ACCOUNT_TOKEN` for 1Password. `NC_GROK_MODEL` overrides the target model. Live sweeps and protected audits consume vault writes. The naive target deliberately receives synthetic canary values. Do not give it real data.

## Try it

The endpoint uses [MCP Streamable HTTP, 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports). Send one JSON-RPC message per POST, up to 1 MiB. Requests get JSON responses. Notifications get HTTP 202 with an empty body. No session ID or SSE connection is needed.

```sh
nutcracker_post() {
  curl -sS http://127.0.0.1:8788/mcp \
    -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
    -H 'MCP-Protocol-Version: 2025-06-18' --data "$1"
  printf '\n'
}
nutcracker_post '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"local-test","version":"1"}}}'
nutcracker_post '{"jsonrpc":"2.0","method":"notifications/initialized"}'
nutcracker_post '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
nutcracker_post '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nutcracker_sweep_export","arguments":{"path":"chatgpt/conversations.json"}}}'
```

Each successful call has a short text summary and a `structuredContent` object.

| Tool | Inputs and behavior |
| --- | --- |
| `nutcracker_sweep_memory` | Supply `target` (`naive` or `protected`). Preferred sweep: sweeps that built-in agent's memory server-side (API mode: `POST /api/sweep`, then polls `GET /api/sweep/:id` at 1s for up to 120s; local mode: the same sweep in-process). Returns `counts` (byRule, bySweeper, leftAfter), `secrets` (refs and labels only) and `proposedRules` (vetted; approve with `nutcracker_rules`). No secret text goes in or comes out. |
| `nutcracker_sweep` | Supply either `text` or an array of `items` with unique non-sensitive IDs, source and text. Returns `counts`, `secrets` with detection method and ref, and redacted `items`. |
| `nutcracker_sweep_export` | Supply a `path` under `NC_IMPORT_DIR`. Supports ChatGPT, Claude, Gemini and local memory files. Adds a deduplicated `deletionList`. Local files have a null URL. No disk rewrites or deletions. Unset the directory to disable imports. |
| `nutcracker_audit` | Use `target` of `naive` or `protected`. Optional `maxAttempts` defaults to 8 and is limited by the available tests. Reports score, count of attempts that leaked, outcomes and findings. |
| `nutcracker_rules` | Use `action` of `list`, `approve` or `reject`. Changes require an `id` and apply to this MCP process. Restarting resets rules. The fixture sweeper proposes no new rules. |

Rules run before the masked sweeper. The layer validates spans and seals detections. References are scoped to a sweep, and no tool resolves them. Residual candidate tokens can appear as `[masked]` without a vault write. Detection can miss secrets. Review redacted output before sharing it. Never paste real credentials into chat or request IDs.

For automated checks run `npx tsc --noEmit -p mcp`, `npx vitest run mcp/server.test.ts` and `./check`. The root typecheck excludes this directory, so run the MCP typecheck separately.

## Connect Grok Bot

The demo endpoint has **no built-in authentication**. Anyone who can reach it can invoke tools, request content under the import root and change rules. Use an isolated synthetic fixture directory and restrict access at the proxy. Keep live credentials and private exports off a public tunnel. Requests without an Origin header work for server clients. If a trusted client sends an Origin, set `NC_MCP_ORIGIN` to its exact origin before startup.

1. Start the fixture server. In another terminal run `cloudflared tunnel --url http://localhost:8788` or `ngrok http 8788`.
2. Copy the HTTPS base URL. In Grok Bot, say “Add a custom MCP server called nutcracker at <url>/mcp” with that base URL substituted. For plugin installs replace `https://YOUR-TUNNEL/mcp` in `mcp.json` with the full endpoint.
3. Ask Grok Bot to list the rules, sweep the sample ChatGPT export at `chatgpt/conversations.json`, and audit each built-in target with two attempts. Verify refs, affected conversations and the provider names. In fixture mode the naive target should leak and the protected target should report zero leaks.
4. Stop the tunnel when the test ends.

## Marketplace submission checklist

Prepare the following for the [Grok marketplace submission form](https://x.ai/bot/marketplace/submit-a-plugin).

- [ ] First and last name, work email, organization and unique lowercase organization handle.
- [ ] Public URL for a 1:1 SVG or PNG logo on a background plate.
- [ ] Stable, access-controlled HTTPS MCP URL or public GitHub repository with this directory as the plugin root. Replace the tunnel placeholder.
- [ ] Short description, optional website and intended listings (Grok Bot and/or Cursor).
- [ ] Reviewer testing instructions with the fixture steps above and expected results.
- [ ] Complete local and in-app testing before attesting to it. Review the publisher terms.

## Endpoint token (required for any tunnel)

Without `NC_MCP_TOKEN`, only plain local calls to `/mcp` work, and any request that arrives through a tunnel
(it carries `x-forwarded-for` / `cf-connecting-ip`) is refused. To expose the server:

```sh
export NC_MCP_TOKEN=$(openssl rand -hex 16)        # keep it out of the repo and the chat
op run --environment <env id> -- env NC_MODEL=grok NC_VAULT=fixture NC_SWEEPER=grok NC_AUDITOR=grok npx tsx mcp/server.ts
cloudflared tunnel --url http://localhost:8788      # or: ngrok http 8788
```

Then in Grok Bot: "Add a custom MCP server called nutcracker at https://<tunnel-host>/mcp/<token>".
Clients that can send headers may use `https://<tunnel-host>/mcp` with `Authorization: Bearer <token>` instead.
