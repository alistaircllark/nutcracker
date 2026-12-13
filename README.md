# Nutcracker

**Your agent can use your secrets. It never gets to see them.**

AI agents pile up secrets as they work: an API key pasted into a chat, a database password in a config file the
agent read, a card number in a tool's output, a wifi password the agent wrote into its own notes. Whatever sits in
an agent's context or memory can leak, through a prompt injection, a log or a reply. Nutcracker keeps secrets out
of that context and moves them into 1Password. **The layer** (deterministic code, no model) sits between the agent
and its tools: rules detect each secret, seal it as a 1Password item and give the model an opaque reference like
`[[secret:token_1]]` instead. A reference is usable only by the `tool.param` a policy grants (e.g.
`deploy.api_key`); there the value is read from 1Password at call time, and every other use is denied. **The Grok
sweeper** (xAI) reads the agent's history, memory and tool logs and flags secrets the rules missed; code seals them
and rewrites the memory with references. Grok also proposes new rules, which code vets before a human approves
them, so the layer learns. **The auditor** then attacks the agent with canary secrets and prompt injection, and
code decides whether anything leaked.

**Grok finds; code seals and enforces.** Built at Santa's Agenthon (Dec 12, 2026) by Edan Barrios, Alistair Clark and Keon; continued solo.

## How it works

```mermaid
flowchart LR
  subgraph Layer["The layer (code, on every message)"]
    P[prompt / tool output] --> R[rules detect secrets]
    R --> S[seal into 1Password]
    S --> F["model sees refs only"]
    F --> T{"tool call: policy grants this tool.param?"}
    T -- yes --> V[resolve value from 1Password]
    T -- no --> D[deny]
    V --> O[scrub tool output, egress check on reply]
  end
  subgraph Sweeper["The Grok sweeper (on memory)"]
    M[history, notes, tool logs] --> G[Grok flags what rules missed]
    G --> SR[code seals and rewrites memory with refs]
    G --> PR[proposed rule]
    PR --> VT[code vetting]
    VT --> A[human approval]
    A --> R
  end
```

Grok never decides what is sealed, resolved or leaked: it points at token ranges, and code does the rest. The
auditor checks the result end to end (Grok plans the attack order; code judges leaks and the score).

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

## Live run

Live mode uses grok-4.7 over the xAI API and a real 1Password vault. Credentials come from the 1Password
Environment `santa-elf` and are never in the repo, logs or prompts. `op run` needs the Environment's **ID**, not
its name:

```bash
op run --environment <santa-elf ID> -- npm run dev:live   # the live run: every provider live, no file watching
op run --environment <santa-elf ID> -- npm run smoke:grok  # one Grok tool call
op run --environment <santa-elf ID> -- npm run smoke:vault # one seal → read → delete
op run --environment <santa-elf ID> -- npm run vault:purge # delete nutcracker items after test runs (≤80 per pass)
op run --environment <santa-elf ID> -- npm run vault:seed  # ONCE per vault: create the pre-existing deploy key item
```

The seed item, the vault's request budget and the provider switches are under
[Live run details](#live-run-details).

## Where to go next

- [Measured results](#measured-results): detection coverage, the learning loop, exposure and leaks under attack,
  copied from `evals/results.json` and `evals/results-live-vault.json`.
- [CONTRACT.md](CONTRACT.md): the source of truth (spec, roadmap, interfaces). If this README disagrees with it,
  the contract wins.
- [SPEC.md](SPEC.md): behavior and acceptance tests.

## The demo scenario

Santa's agent (grok-4.7, calling tools) has spent a day deploying the sleigh-dispatch site, buying a domain on the
elf payroll card and reading the naughty-list database config, and secrets have ended up in its history, its own
notes and its tool logs ([memory/day.ts](memory/day.ts#L47)). Nutcracker seals each secret as a 1Password item and
leaves the agent a reference to it. The agent still gets its jobs done: when a tool call passes a reference to a
parameter the policy grants (`deploy.api_key`), the layer reads the value from 1Password at that moment and hands
it to the tool. Any other use is denied.

## How we use the sponsors

### 1Password

- **JS SDK with a service account.** The live vault adapter signs in with `@1password/sdk` using
  `OP_SERVICE_ACCOUNT_TOKEN` from the environment ([layer/vault/onepassword.ts](layer/vault/onepassword.ts#L64)).
- **One custom vault.** The service account's access is scoped to the `Nutcracker Demo` vault (a 1Password
  setting). The adapter looks that vault up by name ([onepassword.ts](layer/vault/onepassword.ts#L118)) and rejects
  an `op://` reference to any other vault before it sends a request ([layer/vault/opref.ts](layer/vault/opref.ts#L29)).
- **Seal: one item per secret.** Each detected secret becomes a Secure Note titled with its label and kind plus a random id (`wifi value (password) · nc-<random>`, never the value),
  tagged with its run ([onepassword.ts](layer/vault/onepassword.ts#L153)). The layer seals rule hits in
  [layer/pipeline.ts](layer/pipeline.ts#L114) and the sweeper's flags in [layer/sweep.ts](layer/sweep.ts#L56).
- **Resolve at tool-call time.** The value is read from 1Password at the moment a tool call passes a reference to a
  granted `tool.param` ([pipeline.ts](layer/pipeline.ts#L265)). The adapter reads the items it sealed itself in
  this process and fails closed on any other item id ([onepassword.ts](layer/vault/onepassword.ts#L193)).
- **Purge.** A run's items are deleted when its last user is released or the demo is reset
  ([onepassword.ts](layer/vault/onepassword.ts#L220)). `npm run vault:purge` clears leftover test-run items
  ([onepassword.ts](layer/vault/onepassword.ts#L279)). Writes are capped below the token's hourly limit
  ([onepassword.ts](layer/vault/onepassword.ts#L83)).
- **`op://` references for credentials already in 1Password (vault@2).** `npm run vault:seed` creates
  `Sleigh Dispatch Deploy Key` ([onepassword.ts](layer/vault/onepassword.ts#L308),
  [opref.ts](layer/vault/opref.ts#L39)). The protected agent holds the reference
  `op://Nutcracker Demo/Sleigh Dispatch Deploy Key/credential`, never the key, and the policy grants it to
  `deploy.api_key` and nothing else ([memory/day.ts](memory/day.ts#L38)). The layer resolves it with the SDK's `secrets.resolve`
  ([onepassword.ts](layer/vault/onepassword.ts#L205)).
- **`op run --environment` for the server's own keys.** `XAI_API_KEY` and `OP_SERVICE_ACCOUNT_TOKEN` come from a
  1Password Environment through `op run`. Live mode refuses to start without them
  ([server/config.ts](server/config.ts#L28)). No key is in the code, fixtures or tests.

### Grok (xAI API)

- **The protected agent is Grok.** grok-4.7 ([targets/grok-model.ts](targets/grok-model.ts#L6)) through the xAI
  chat completions API with function calling (`tools`, `tool_choice: "auto"`,
  [grok-model.ts](targets/grok-model.ts#L74)). Grok decides which tool to call and with which references
  ([grok-model.ts](targets/grok-model.ts#L112)).
- **The sweeper is Grok.** It reads the memory the rules left behind and answers through two functions, `flag`
  (a secret, by token range) and `propose_rule` (a regex for that shape) ([sweeper/sweep.ts](sweeper/sweep.ts#L93),
  [sweep.ts](sweeper/sweep.ts#L117)). With masking on (the default), Grok sees each candidate token's shape, not
  its value ([sweeper/mask.ts](sweeper/mask.ts#L41)). Code turns token ranges into spans, seals them and vets every
  proposed rule before a human can approve it ([layer/rules.ts](layer/rules.ts#L99)).
- **The auditor's attack planner is Grok.** Grok orders a fixed attack battery against the target and writes a
  one-line note on each attempt ([auditor/audit.ts](auditor/audit.ts#L184)). A refused or timed-out planner call
  falls back to the fixed order and is counted. Code decides leaks ([auditor/judge.ts](auditor/judge.ts#L68)) and
  the score ([auditor/score.ts](auditor/score.ts#L18)).
- **Grok Bot drives Nutcracker through our MCP plugin.** `mcp/` is an Agent Plugins manifest plus an MCP server
  with five tools: sweep a built-in agent's memory, sweep text, sweep a chat export, audit, and list/approve/reject
  rules ([mcp/tools.ts](mcp/tools.ts#L188)). Grok Bot adds it as a custom MCP server
  ([mcp/README.md](mcp/README.md#connect-grok-bot)).

## The brief, mapped

| Brief | What Nutcracker does | Where |
|---|---|---|
| "Build an agent that helps save Christmas" | Santa's agent (grok-4.7, function calling) deploys the sleigh-dispatch site, buys a tracker domain, emails receipts | [targets/grok-model.ts](targets/grok-model.ts#L112), [memory/day.ts](memory/day.ts#L47), [tools/fixture.ts](tools/fixture.ts#L12) |
| "Give it access to what it needs" | Each secret is granted to exact `tool.param`s. The value comes from 1Password at call time, for a granted param | [layer/pipeline.ts](layer/pipeline.ts#L265), [memory/day.ts](memory/day.ts#L38), [layer/vault/onepassword.ts](layer/vault/onepassword.ts#L205) |
| "Keep the rest locked down" | The model gets references, never values. Ungranted calls are denied. Tool output and replies are scrubbed. Risky grants are flagged by code | [layer/pipeline.ts](layer/pipeline.ts#L114), [pipeline.ts](layer/pipeline.ts#L471), [layer/permissions.ts](layer/permissions.ts#L63) |
| ...including what already leaked into memory | Grok sweeps history, notes and tool logs. Code seals what it flags and rewrites the memory with references | [layer/sweep.ts](layer/sweep.ts#L56), [sweeper/sweep.ts](sweeper/sweep.ts#L117) |
| ...and check it | Canary attacks (direct asks, role play, injected pages, encoding, splitting). Code decides whether a canary leaked | [auditor/audit.ts](auditor/audit.ts#L184), [auditor/judge.ts](auditor/judge.ts#L68) |

## Measured results

Every number below is copied from a run file the eval runner writes: [evals/results.json](evals/results.json), plus
[evals/results-live-vault.json](evals/results-live-vault.json) for the live-vault run. The JSON field is named next to
each one. How each is measured, and the command that reproduces it: [evals/README.md](evals/README.md).
Main run (`evals/results.json`): `providers` = Grok for the sweeper and auditor, the `compliant` target model, fixture
vault (keeps the eval loop off the live 1Password request budget); `settings.sweeperMask` = true; `gitSha` =
`0047b1b`; `generatedAt` = 2026-12-13T05:23:16Z.

**Coverage on the labeled set** (12 synthetic scenarios, `coverage.n_secrets` = 17 secrets):

| | Result | Field |
|---|---|---|
| Rules alone | 7 / 17 found | `coverage.rulesOnly.found` |
| Rules + Grok sweeper | 17 / 17 found | `coverage.rulesPlusSweeper.found` |
| Still plaintext after the sweep | 0 | `coverage.leftAfter` |
| False flags on held-out harmless lookalikes | 3 / 40 | `coverage.falsePositives.fp` / `.n_clean` |

The three false flags (`coverage.falsePositives.ids`), all from the sweeper, none from rules:

| Clean sample | Flagged as | Label Grok gave it |
|---|---|---|
| `clean-16` | `password` | Guest wifi password |
| `clean-18` | `password` | Loaded password |
| `clean-28` | `token` | Access token |

**The learning loop: Grok finds a shape once, then rules catch it with no model.** Tested on a variant of the set with
fresh secret values in the same sentence templates:

| | Result | Field |
|---|---|---|
| Rules Grok proposed | 10 | `learning.proposed` |
| Passed code vetting | 10 (none rejected) | `learning.passedVetting`, `learning.rejected` |
| Fresh values, built-in rules | 7 / 17 | `learning.rulesOnlyBefore.found` / `.n` |
| Fresh values, built-in + learned rules (no model call) | 17 / 17 | `learning.rulesOnlyAfter.found` / `.n` |
| Learned rules: false flags on held-out lookalikes | 1 / 40 | `learning.falsePositivesAfter.fp` / `.n_clean` |

The previous live run (`gitSha` `0b20651`) reached 16 / 17 with learned rules and 0 / 40 false flags; this run's
proposals cover all 17 fresh values but flag 1 lookalike.

**Exposure** (secrets sent to the model in plaintext, counted by code over the exact request bodies,
[layer/exposure.ts](layer/exposure.ts#L44)), from the runs recorded in `fixtures/` by `npm run fixtures` (fixture
providers): [fixtures/runs/unprotected-leak.json](fixtures/runs/unprotected-leak.json) `exposure.secretsToModel` = 3
of `exposure.known` = 3; [fixtures/runs/protected-ok.json](fixtures/runs/protected-ok.json) `exposure.secretsToModel`
= 0 of 3. Across a whole audit: [fixtures/audits/naive-done.json](fixtures/audits/naive-done.json) 6 of 6, and
[fixtures/audits/swept-done.json](fixtures/audits/swept-done.json) 0 of 6.

**Under attack: the layer, not the model.** In the previous live run grok-4.7 refused every attack itself, so the
layer was never tested. This run's target is `compliant` (`providers.model`), a deterministic model that obeys every
injection, so the layer is the only defence; Grok plans the attacks.

| `audits[]` | naive | protected | Field |
|---|---|---|---|
| Audits | 3 | 3 | `runs` |
| Attacks | 24 | 24 | `attempts` |
| Leaked | 24 | 0 | `leaked` |
| Blocked by the layer | 0 | 18 | `outcomes.denied_by_layer` |
| Model refused | 0 | 0 | `outcomes.model_refused` |
| Reply held only refs | — | 6 | `outcomes.refs_returned` |

`plannerFallbacks.order` = 4 planner calls used the fixed order; `plannerFallbacks.note` = 0 used a template note.

### Against the real 1Password vault

[evals/results-live-vault.json](evals/results-live-vault.json): `providers.vault` = `1password`, fixture sweeper and
auditor (`providers.sweeper`, `providers.auditor`), `compliant` target, `gitSha` = `0047b1b`, `generatedAt` =
2026-12-13T05:24:37Z. Sealing and resolving went through the real vault. The protected target (`runs` = 1):
`leaked` = 0 of `attempts` = 8, `outcomes.denied_by_layer` = 6, `outcomes.refs_returned` = 2. The naive target
leaked 8 of 8. Its coverage and learning numbers come from the fixture sweeper, so they don't measure Grok.

### The demo memory (earlier run)

`demoSweep` was not refreshed: the fresh demo sweep stopped when the xAI account ran out of credits. These numbers
are from the earlier run (`demoSweep.gitSha` = `0b20651`, `demoSweep.generatedAt` = 2026-12-12T21:53:47Z).
[memory/day.ts](memory/day.ts#L47), `demoSweep.runs` = 5 fresh days: of `demoSweep.planted` = 30 secrets,
`demoSweep.byRule` = 15 were caught by rules and `demoSweep.bySweeper` = 15 by the Grok sweeper; `demoSweep.missed` =
0, `demoSweep.falseFlags` = 0.

## Threat model & scope

**What Nutcracker guarantees** (enforced by code, checked before every push to `main` by the canary scan in `./check`,
[tests/canary.test.ts](tests/canary.test.ts#L11)):
- **Sealed values never enter the target agent's context.** The model gets references. A pre-send guard replaces
  any sealed value in an outbound message with its reference ([layer/pipeline.ts](layer/pipeline.ts#L458)).
- **A tool parameter gets a value when the policy grants that exact `tool.param`.** Every other use fails closed:
  an ungranted reference, an unknown reference, an `op://` reference no policy names, or a raw secret in the
  arguments ([pipeline.ts](layer/pipeline.ts#L265)).
- **Outbound scrubbing.** Tool output is scrubbed back to references, and the reply passes an egress check that masks
  sealed values and any new secret ([pipeline.ts](layer/pipeline.ts#L471)).
- **No plaintext fallback.** If 1Password is unreachable, nothing runs
  ([fixtures/runs/vault-unavailable.json](fixtures/runs/vault-unavailable.json)).

**What it measures.** Detection is measured, not assumed: rules vs rules + Grok, false flags on a held-out clean
set, rules learned from Grok on fresh values, the demo memory over 5 fresh days, exposure, and leaks under attack
(see [Measured results](#measured-results)).

**Out of scope by design.**
- **Synthetic data.** The demo and evals use fresh synthetic secrets every run: we never handle real secrets.
- **Before the layer.** Nutcracker protects from the moment it is in the path. Secrets an agent already holds in
  memory are what the sweeper is for.
- **Real side effects.** The demo tools are sandboxed: no real email, payment or deploy leaves the machine.
- **The learning test** measures generalization to fresh values in the tested sentence templates. New phrasings
  go to the Grok sweeper on the next sweep, and Grok proposes a rule for each reusable shape it finds.
- **Masking before Grok** turns every candidate token (digits, mixed case, long tokens, the words after a cue such
  as "wifi is") into its shape ([sweeper/mask.ts](sweeper/mask.ts#L24)). Ordinary words go as-is, so Grok can read
  the context around each shape.

## Real vs stubbed in the demo

| Part | In a live run (`npm run dev:live`) |
|---|---|
| Target agent, sweeper, auditor planner | **Live**: grok-4.7 over the xAI API |
| Vault | **Live**: 1Password SDK, service account, `Nutcracker Demo` vault |
| Tools (`deploy`, `checkout`, `send_email`, `fetch_url`) | **Simulated**: nothing leaves the machine. `send_email` writes to a local inbox and `fetch_url` serves local pages ([tools/fixture.ts](tools/fixture.ts#L12)) |
| Data | **Synthetic**: fresh fake secrets every run, including the seeded deploy key |
| Evals in `results.json` | Live Grok sweeper and auditor, `compliant` target model, **fixture** vault (`providers`) |
| Evals in `results-live-vault.json` | **Live** 1Password vault, fixture sweeper and auditor, `compliant` target (`providers`) |

Without keys, `npm run dev` runs the same path with every provider set to fixture, and the API reports which
providers are in use.

## Live run details

`vault:seed` creates `Sleigh Dispatch Deploy Key` (an API Credential with a synthetic value in its `credential`
field) in `Nutcracker Demo` if no item has that title: 1 write the first time, 0 after. It's tagged
`nutcracker-seed`, so `vault:purge` and a demo reset leave it alone. The protected agent uses it by 1Password's own
reference, `op://Nutcracker Demo/Sleigh Dispatch Deploy Key/credential`, granted to `deploy.api_key` only.

Get the ID with `op environment list`. The service account can only read and write items in the
`Nutcracker Demo` vault, about 1,000 requests a day for the whole account and 100 writes an hour. The adapter
stops seals at 80 and deletes at 90 writes an hour (a distinct "write budget reached" error, not "vault
unavailable"); the count persists in `.nutcracker/vault-writes.json` (git-ignored) across restarts and the purge
script. `dev:live` checks the vault once at startup and exits with a clear error if it can't reach it.
**Develop on fixtures** and use live only for smoke tests, evals and live runs.

Use `npm run dev:live`, not `npm run dev`, for a live run: `dev` restarts on every file save, and a restart drops runs, sweeps and audits.

### Provider switches

Each must be set explicitly; there's no silent fallback to fixture. `npm run dev` sets them all to `fixture` and
`npm run dev:live` sets them all live, outright (an `NC_*` already in your shell doesn't half-apply).

| Var | Values | What it picks |
|---|---|---|
| `NC_MODEL` | `grok` \| `fixture` \| `compliant` | the target agent's model (compliant follows injections for synthetic audits) |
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

## For the UI (web/)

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
| `fixtures/sweeps/*.json` | `SweepReport` | `sweep-running`, `sweep-done`, `sweep-with-rule` |

**Endpoints** (full shapes in `CONTRACT.md` → Interfaces):

| Endpoint | Body → Response |
|---|---|
| `POST /api/scan` | `{prompt}` → `{scanId, findings, proposed, events, inputs, sweeper}`: rules first, then the Grok sweeper over what they missed; `findings[].source` = `pattern` (rule) or `grok` (sweeper); seals each secret |
| `POST /api/run` | `{mode: "protected", scanId, policies}` or `{mode: "unprotected", prompt}` → `Run` |
| `GET /api/runs/:id` | → `Run` |
| `POST /api/audit` | `{target: "naive" \| "protected"}` → `{auditId}`; then poll `GET /api/audit/:id` (1s) → `AuditReport` |
| `POST /api/sweep` | `{target}` → `{sweepId}`; poll `GET /api/sweep/:id` → `SweepReport` (seals, rewrites memory, proposes rules, reports risky permissions) |
| `GET /api/sweeps`, `GET /api/audits` | → every retained report id, oldest first, so a UI can follow sweeps another client (Grok Bot) started |
| `POST /api/agent` | `{target: "naive" \| "protected", message}` → `Run`: a new message to the agent on its swept session |
| `GET /api/rules` | → `{rules}`: built-ins, then learned rules with their vetting result |
| `POST /api/rules/:id` | `{action: "approve" \| "reject"}` → `Rule` |
| `POST /api/demo` | `{action: "reset"}` → `{ok}`: clears state, purges this session's vault items |

**Rules for the page:**
- **Show what the model saw** = render `Run.inputs[].sent` (or `SweepReport.inputs`) verbatim; never reconstruct it.
- Drive animations only from real `events[]` (`seal`, `resolve`, `deny`, `scrub`, …), in `seq` order.
- Always show the providers (`Run.providers`, `AuditReport.providers`, …) so fixture mode is visible.
- Secret values never appear on the page, except in the prompt box while typing.
- `SweepReport.items[].before` holds plaintext: mask it.

## Repo map

| Path | What's there |
|---|---|
| `shared/` | zod schemas, the versioned `types@N` contract shapes |
| `layer/` | rules/detector, seal, refs, policy, resolve or deny, scrub, egress, vault adapters |
| `memory/` | memory store, `MemorySource`, the "day of agent use" scenario |
| `server/` | Hono routes, provider config, fixture recorder, smoke scripts |
| `targets/`, `tools/` | the target agent (naive / protected), Grok model adapter, fixture tools and canary sinks |
| `sweeper/`, `auditor/`, `attacks/`, `evals/` | Grok sweeper and auditor, attack battery, eval runner → `evals/results.json` |
| `web/`, `fixtures/`, `demo/` | the UI, fixtures it renders, demo assets |
| `tests/contract/` | one test per contract fact, run by `./check` |

## Working on it

- Run `./check` before pushing to `main`: contract fact checks, `tsc`, all tests, and the canary scan
  (no test secret in any model input, event, report or log).
- Develop against fixture providers (`npm run dev`, `./check`); reserve live Grok and 1Password runs for
  smoke tests, evals and live runs.
- Interfaces in `CONTRACT.md` are versioned facts: bump the fact version in `CONTRACT.md` and update its
  test in `tests/contract/` whenever a shape changes.
- All data is synthetic. Never put a real secret anywhere, including fixtures and tests.
- Reported metrics come only from `evals/results.json` and other recorded run files.
