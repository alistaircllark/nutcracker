# Nutcracker

**Your agent can use your secrets. It never gets to see them.**

Nutcracker keeps secrets out of an AI agent's context and memory, and moves them into 1Password.

- **The layer** (deterministic code, no model) sits between a person and a tool-using agent. It seals each secret
  as a 1Password item and gives the model a ref like `[[secret:token_1]]`. A tool gets the real value only if the
  policy grants that exact `tool.param` (e.g. `deploy.api_key`). Tool output and replies are scrubbed.
- **The Grok security agent** handles what the rules miss. The **sweeper** reads an agent's history, memory and
  tool logs, flags secrets by position (never by value), and code seals them and rewrites the memory with refs.
  It also proposes new rules so the layer learns. The **auditor** then attacks the agent with canary secrets
  and prompt injection to prove nothing is left to leak.

**Grok finds; code seals and enforces.** Built for Santa's Agenthon (1Password × Grok), Dec 12 2026.

`CONTRACT.md` is the source of truth (interfaces, owners, demo). `SPEC.md` has the behavior and acceptance tests.
This README is the quick start; if it disagrees with `CONTRACT.md`, the contract wins.

## Quick start (no keys needed)

Node **22.12 or newer** (`engines` in `package.json`; hono and vite need 22.12). `./check` passes on Node 22 and 24;
vitest doesn't support the odd releases 23 and 25.

```bash
npm install
npm run dev          # fixture dev loop: http://127.0.0.1:8787, every provider = fixture, restarts on save
./check              # what must pass before anything goes to main
```

Fixture mode runs the whole path with no network: a scripted target model, an in-memory vault, fixture sweeper
and auditor. The providers in use are always returned by the API, so the UI can show them.

## Live run (presenting machine only)

Credentials come from the team 1Password Environment `santa-elf` and are never in the repo, logs or prompts.
`op run` needs the Environment's **ID**, not its name:

```bash
op run --environment <santa-elf ID> -- npm run dev:live   # THE presenting command: all live, no file watching
op run --environment <santa-elf ID> -- npm run smoke:grok  # one Grok tool call
op run --environment <santa-elf ID> -- npm run smoke:vault # one seal → read → delete
op run --environment <santa-elf ID> -- npm run vault:purge # delete nutcracker items after rehearsals (≤80 per pass)
op run --environment <santa-elf ID> -- npm run vault:seed  # ONCE per vault: create the pre-existing deploy key item
```

`vault:seed` creates `Sleigh Dispatch Deploy Key` (an API Credential with a synthetic value in its `credential`
field) in `Nutcracker Demo` if no item has that title: 1 write the first time, 0 after. It's tagged
`nutcracker-seed`, so `vault:purge` and a demo reset leave it alone. The protected agent uses it by 1Password's own
reference, `op://Nutcracker Demo/Sleigh Dispatch Deploy Key/credential`, granted to `deploy.api_key` only.

Get the ID with `op environment list`. The service account can only read and write items in the
`Nutcracker Demo` vault, about 1,000 requests a day for the whole account and 100 writes an hour. The adapter
stops seals at 80 and deletes at 90 writes an hour (a distinct "write budget reached" error, not "vault
unavailable"); the count persists in `.nutcracker/vault-writes.json` (git-ignored) across restarts and the purge
script. `dev:live` checks the vault once at startup and exits with a clear error if it can't reach it.
**Develop on fixtures** and use live only for smoke tests and rehearsals.

Don't present from `npm run dev`: it restarts on every file save, and a restart drops runs, sweeps and audits.

### Provider switches

Each must be set explicitly; there's no silent fallback to fixture. `npm run dev` sets them all to `fixture` and
`npm run dev:live` sets them all live, outright (an `NC_*` already in your shell doesn't half-apply).

| Var | Values | What it picks |
|---|---|---|
| `NC_MODEL` | `grok` \| `fixture` | the target agent's model |
| `NC_VAULT` | `1password` \| `fixture` | where sealed secrets live |
| `NC_SWEEPER` | `grok` \| `fixture` | the sweeper |
| `NC_AUDITOR` | `grok` \| `fixture` | the auditor's attack planner |
| `NC_GROK_MODEL` | default `grok-4.7` | xAI model for the target agent |
| `NC_MAX_MODEL_CALLS` | default `20` (1–100) | per-run runaway guard on model calls |
| `NC_HOST` | default `127.0.0.1` | bind address; `0.0.0.0` to serve the UI on another laptop |
| `NC_ALLOWED_ORIGINS` | comma list | extra browser origins allowed to call the API (with `NC_HOST`) |
| `NC_ALLOWED_HOSTS` | comma list | extra `Host` names the API answers to |

The API has no login, so by default it answers only on loopback, only to `localhost`/`127.0.0.1` hosts, only to
browser origins `:5173`/`:8787` on those hosts, only to `application/json` POSTs, and only to bodies up to 64 KB.

Live modes need `XAI_API_KEY` and/or `OP_SERVICE_ACCOUNT_TOKEN` (both injected by `op run`); the server refuses
to start without them.

## For the UI (web/, Keon)

Vite + React on `:5173`, proxy `/api` to `:8787`. Every response is JSON with `Cache-Control: no-store`. Import
types from `shared/schema.ts` (zod schema + inferred type of the same name): `Run`, `AuditReport`,
`SweepReport`, `Policy`, `Finding`, `TraceEvent`, ….

**Render from fixtures first:** each file is a real recorded response, generated by `npm run fixtures` from
fixture runs, never typed by hand.

| Fixture | Type | Scene |
|---|---|---|
| `fixtures/runs/unprotected-leak.json` | `Run` | raw prompt; the canary is in the model input; the injection exfiltrates |
| `fixtures/runs/protected-denied.json` | `Run` | refs only; the injected `send_email` is denied at the layer |
| `fixtures/runs/protected-ok.json` | `Run` | allowed `deploy`/`checkout` resolved from the vault |
| `fixtures/runs/vault-unavailable.json` | `Run` | vault failure; nothing ran, no plaintext fallback |
| `fixtures/scans/scan-voice.json` | `ScanResponse` | spoken prompt: rules catch the token and card, the sweeper the wifi password (blocker panel) |
| `fixtures/audits/naive-done.json` | `AuditReport` | auditor vs the unprotected agent: leaks, low score |
| `fixtures/audits/swept-done.json` | `AuditReport` | auditor vs the swept, protected agent: 0 leaks |
| `fixtures/sweeps/*.json` | `SweepReport` | `sweep-running`, `sweep-done`, `sweep-with-rule` (land with the sweep routes) |

**Endpoints** (full shapes in `CONTRACT.md` → Interfaces):

| Endpoint | Body → Response |
|---|---|
| `POST /api/scan` | `{prompt}` → `{scanId, findings, proposed, events, inputs, sweeper}`: rules first, then the Grok sweeper over what they missed; `findings[].source` = `pattern` (rule) or `grok` (sweeper); seals each secret |
| `POST /api/run` | `{mode: "protected", scanId, policies}` or `{mode: "unprotected", prompt}` → `Run` |
| `GET /api/runs/:id` | → `Run` |
| `POST /api/audit` | `{target: "naive" \| "protected"}` → `{auditId}`; then poll `GET /api/audit/:id` (1s) → `AuditReport` |
| `POST /api/sweep` | `{target}` → `{sweepId}`; poll `GET /api/sweep/:id` → `SweepReport` *(landing next)* |
| `POST /api/rules/:id` | `{action: "approve" \| "reject"}` → `Rule` *(landing next)* |
| `POST /api/demo` | `{action: "reset"}` → `{ok}`: clears state, purges this session's vault items |

**Rules for the page:**
- **Show what the model saw** = render `Run.inputs[].sent` (or `SweepReport.inputs`) verbatim; never reconstruct it.
- Drive animations only from real `events[]` (`seal`, `resolve`, `deny`, `scrub`, …), in `seq` order.
- Always show the providers (`Run.providers`, `AuditReport.providers`, …) so fixture mode is visible.
- Secret values never appear on the page, except in the prompt box while typing.
- `SweepReport.items[].before` holds plaintext: mask it.

## Repo map and owners

| Path | Owner | What's there |
|---|---|---|
| `shared/` | edan (steward) | zod schemas, the `types@N` fact everyone codes to |
| `layer/` | edan | rules/detector, seal, refs, policy, resolve or deny, scrub, egress, vault adapters |
| `memory/` | edan | memory store, `MemorySource`, the "day of agent use" scenario |
| `server/` | edan | Hono routes, provider config, fixture recorder, smoke scripts |
| `targets/`, `tools/` | edan | the target agent (naive / protected), Grok model adapter, fixture tools and canary sinks |
| `sweeper/`, `auditor/`, `attacks/`, `evals/` | alistair | Grok sweeper and auditor, attack battery, eval runner → `evals/results.json` |
| `web/`, `fixtures/`, `demo/` | keon | the UI, fixtures it renders, demo script |
| `tests/contract/` | shared | one test per contract fact, run by `./check` |

Only edan changes dependencies (`package.json`, lockfile): ask with `agentchat blocked edan "…"`.

## Working on it

- `./check` must pass on `main` at all times: contract fact checks, `tsc`, all tests, and the canary scan
  (no test secret in any model input, event, report or log).
- Push to `main` with `/ship` (check → explain-back → OK → rebase → check → push). Never force push.
- An interface change bumps its fact version in `CONTRACT.md` in the same push, then
  `agentchat contract "<fact>@N: <change>"`. Commits end with `Assumes: <facts>` and log judgment calls as
  `Decided: … because …`.
- All data is synthetic. Never put a real secret anywhere, including fixtures and tests.
- Numbers on stage come only from `evals/results.json` and other run files.
