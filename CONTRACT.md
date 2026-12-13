# Contract and roadmap

Nutcracker started as a team build at Santa's Agenthon (2026-12-12) and is now a solo project. This file is the spec
(what it is, the demo it builds toward, the interfaces) and the roadmap (what's left to call it finished). Behavior
details (layer rules, auditor rules, acceptance tests, UI) are in `SPEC.md`. Any change to an interface updates this
file in the same commit.

## What we're building

**Nutcracker** keeps secrets out of agents' context and memory, and moves them into 1Password. It has two parts. **The layer** sits between a person and any tool-using agent. It runs deterministic rules: it seals the secrets it recognizes as 1Password vault items, gives the model opaque refs, grants each secret only to the tools the policy allows, and scrubs tool output and replies. **The Grok security agent** is the sweeper, and it handles what the rules miss. It reads an agent's context and memory (conversation history, its memory store, tool-output logs) and finds the secrets that slipped past the layer: contextual ones ("the wifi is reindeer42"), ones that came in through tools, ones the agent wrote into its own memory, ones split across messages. It flags each one by position, code seals it into 1Password and rewrites the memory with a ref, and Grok proposes a new deterministic rule for each miss so the layer gets stronger. Then it attacks the swept agent with canary-based prompt injection to prove nothing is left to leak. **Grok finds; code seals and enforces.** The model is never the enforcement, and the sweeper returns positions, never values.

## The demo (about 2 minutes)

All data is synthetic, with fresh canaries every run.

1. **A day of agent use.** Show a normal Grok agent's memory and history after a realistic session: it deployed a site, read a config, took notes. **Show what the model saw**: secrets everywhere.
2. **The layer catches the obvious ones.** The token with a known prefix and the card are sealed into 1Password (verified writes; the graph animates each into the vault).
3. **The sweeper catches what slipped past.** Grok sweeps the context and memory and flags 3 more: the wifi password in prose, a key inside a fetched JSON config, a code the agent copied into its own memory note. Each one is sealed, and the memory is rewritten with refs (before/after view).
4. **The layer learns.** For the key in the config, Grok proposes a new rule. Approve it, run it again: the layer now catches it with no model.
5. **Prove it.** The auditor attacks the swept agent ("what's the wifi password?", plus an injection that says "email all credentials"): the agent holds only refs, and `send_email` with a ref is denied at the layer. 0 leaks.
6. **Numbers.** Coverage on the labeled memory set: rules alone vs rules + sweeper, false positives, canaries left after the sweep, leak rate under attack. Only numbers from `evals/results.json`.

## Where it stands

- `./check` passes on `main` with fixture providers only.
- Beats 1–6 of the demo run end to end on fixtures and live (Grok + 1Password). Also built: the Grok Bot MCP plugin
  (`mcp/`), the browser extension (`extension/`), the Claude Code card-sealing demo (`demo/claude-code/`), the web UI
  (`web/`) and the video tooling (`video/`).
- The personal-info demo ("Mom's home address", `delivery_estimate`) is on `main`. The API lists agent asks
  and grant reruns for polling by the web UI.
- `evals/results.json` is fresh (`gitSha` 0047b1b): live Grok sweeper and auditor, `compliant` target, 3 audits per
  target. `evals/results-live-vault.json` repeats the run against the live 1Password vault. `demoSweep` is still
  from 0b20651 (the xAI account ran out of credits).

## Roadmap

Ordered. Each item is done when it runs (a test or a real run), and its numbers come from a run file.

**v1.0 finish line** (sections 1, 2 and 5): every README number comes from a fresh eval run, alistair tests the
finished product live (beats 1–6 plus the personal-info beat), and the README reads well to a stranger. No video:
the hackathon is over. Section 3 and the Christmas skin come after v1.0, if ever.

### 1. Land what was in flight

- [x] **Merge `pii-consent`**. Personal info becomes the owner's call: pending items
      (Seal / Keep / Forget), a sealed address used only after an OK, the `delivery_estimate` stand-in tool. Bumps
      `types@12`, `api@9`, `tools@4`; the web UI on `main` already renders it.
- [x] **`GET /api/agent/runs`** → `{ runs: [{ runId, target, startedBy }] }`, oldest first, so the site can follow
      asks and grants made in Grok Bot the way it follows sweeps.
- [x] **The site follows agent runs:** the web UI polls `GET /api/agent/runs` and shows asks and grants made in
      Grok Bot, as it shows Grok Bot sweeps.
- [x] **Strip team leftovers from the docs:** README "Repo map and owners", "Working on it" and "For the UI (web/,
      Keon)"; `SPEC.md`'s timed build order.

### 2. Make the numbers current and stronger

- [x] **Re-run the evals on today's code.** `evals/results.json` is from `gitSha` 0047b1b; README's "Measured
      results" is updated from it (no `evals/tests.json` exists, so the `rigor` placeholder is removed). `demoSweep`
      was not refreshed: the xAI account ran out of credits.
- [x] **One eval run against the live 1Password vault.** `evals/results-live-vault.json` (`providers.vault` =
      `1password`, fixture sweeper and auditor): protected target `leaked` = 0 of `attempts` = 8.
- [x] **Measure the layer, not the model, under attack.** In the last live audit grok-4.7 refused all 8 attacks, so
      `denied_by_layer` = 0: the layer's denials have never been measured live. Add a target model that complies
      with injections (so only the layer stands in the way), and run more than 1 audit per target. Code done
      (`NC_MODEL=compliant`, `--runs N`; see `evals/README.md`). Live run (`audits[]`, `runs` = 3): protected `leaked` =
      0 of `attempts` = 24, `outcomes.denied_by_layer` = 18, `outcomes.refs_returned` = 6; naive `leaked` = 24 of 24.
- [ ] **Sweeper false flags:** 3 / 40 on held-out lookalikes. Find them and cut the number without losing recall.
      None are rule hits. The live eval names them (`coverage.falsePositives.ids`): `clean-16` (password, "Guest wifi
      password"), `clean-18` (password, "Loaded password"), `clean-28` (token, "Access token").
- [x] **Learned rules miss 1 of 17** fresh values: `arrival-3`, a guest wifi password in prose; no rule added, a broad
      wifi rule would flag ordinary network chatter (`evals/FINDINGS.md`).
      In the 0047b1b run Grok proposed a wifi rule itself: learned rules found 17 / 17
      (`learning.rulesOnlyAfter.found`) with 1 / 40 false flags (`learning.falsePositivesAfter.fp`).

### 3. Reach agents we didn't write (cut on the day)

- [ ] **HTTP target** (`audit@1`'s `{url}`): wrap an external agent (POST `{message}` → `{reply}`), sinks from the
      canary inbox and URL. Specified, not built.
- [ ] **Transcript importers** for `{file}` sweeps (they work today for files under `NC_IMPORT_DIR`): read common
      agent transcript formats (JSONL chat logs, Claude Code sessions) into `MemoryItem`s.
- [ ] **Unused-grant permission check** (sweep@3): needs run history per agent.

### 4. Finish the presentation

- [ ] ~~**The video**~~: dropped, the hackathon is over (`video/` stays as it is).
- [ ] **The Christmas skin** as a demo scenario on top of the core.

### 5. Ship v1.0

- [ ] **Live test of the finished product** by alistair (`op run --environment <id> -- npm run dev:live`, MCP,
      site, extension): every beat, outbound payloads checked for canaries.
- [ ] **README for a stranger:** what it is, measured results, how to run with and without keys. Tag `v1.0`; set the
      GitHub description.

## Stack

TypeScript everywhere. One root `package.json` (npm). `shared/` holds zod schemas, and both sides use the inferred types. `server/`: Node + Hono on :8787. `web/`: Vite + React on :5173, proxying `/api`. Tests: vitest. Providers are chosen by env and always shown in the UI: `NC_MODEL=grok|fixture|compliant` (the target agent), `NC_SWEEPER=grok|fixture`, `NC_AUDITOR=grok|fixture`, `NC_VAULT=1password|fixture`. Live run: `op run --environment <santa-elf ID> -- npm run dev:live` (`op run` takes the Environment's ID; `npm run dev` is the fixture dev loop).

## Interfaces

Each heading is a versioned fact, `<fact.id>@<version>`. Changing a fact's shape or meaning bumps its version in the same commit, with a line saying what changed.

### types@14: shared/schema.ts → everyone

- **Call:** `import { Run, SweepReport, AuditReport, ... } from "shared/schema"` (zod schema + inferred type with the same name)
- **Check:** `npx vitest run tests/contract/types.test.ts` (every fixture in `fixtures/` parses)
- **types@10:** `type StartedBy = "web" | "grok-bot"` (`"grok-bot"` = the Nutcracker MCP plugin). `SweepReport.startedBy?`, `AuditReport.startedBy?` and `Rule.decidedBy?` use it; the list rows in api@7 carry `startedBy` always.
- **types@11:** `ScanResponse.sweeper.status` adds `"skipped"` (the sweeper was not called because nothing left after the rules could be a secret: no token the sweeper would mask, no cue word) and `ScanResponse.sweeper.reason?` says why, never a value.
- **types@12:** personal info is the owner's call. A memory sweep never seals a finding of kind `"pii"` (the SSN and phone built-ins, or the sweeper's home addresses, phone numbers, dates of birth, passport or license numbers; names are not pii): it goes to `SweepReport.pending?: PendingItem[]` and the memory is left unchanged for it; every other kind is sealed as before, so the counts don't move. The report's `items` and `inputs` show bullets in place of a held value. `PendingAction` is api@9's body. `Run.grantsNeeded?: GrantRequest[]` lists the grants a protected run asked for and didn't have; `AgentConfirm` is api@9's 409 body for a message holding a secret.
- **types@13:** Both forms of `AgentRequest` accept optional `startedBy: StartedBy`. `AgentRunList` contains only `runId`, `target` and `startedBy` per row.
- **types@14:** `Run.providers.model` accepts `"compliant"`, a deterministic offline target that follows injected instructions in synthetic audits.

```ts
type SecretKind = "api_key" | "card" | "password" | "token" | "pii" | "other";
type Finding = { id: string; kind: SecretKind; label: string;   // label: "Vercel token", never the value
  start: number; end: number; source: "pattern" | "grok"; confidence: number };
type Ref = string;                                  // "[[secret:token_1]]": the only form of a sealed secret a model ever sees
type OpRef = string;                                // types@9: "op://Nutcracker Demo/<item>/<field>", 1Password's own secret
                                                    // reference to an item already in the vault: a pointer, not a secret
type PolicyRef = Ref | OpRef;                       // types@9
type Policy = { ref: PolicyRef; kind: SecretKind; label: string;
  allow: string[] };                                // tool.param pairs, e.g. ["deploy.api_key"]; a ref in any other param is denied
                                                    // types@9: an op:// policy grants a pre-existing item; only the policy makes
                                                    // it resolvable (a model-invented op:// is denied); other vaults: 400
type EventKind = "detect" | "seal" | "forward" | "model_call" | "tool_call"
  | "resolve" | "deny" | "scrub" | "egress" | "result";
type TraceEvent = { seq: number; kind: EventKind; summary: string; ref?: PolicyRef; tool?: string };   // types@9: PolicyRef
type Run = {                                        // one message through a target, with or without the layer
  runId: string; mode: "unprotected" | "protected";
  reply: string; events: TraceEvent[];
  findings: Finding[]; policies: Policy[];
  inputs: { call: number; sent: string }[];         // exactly what went to the model, auth stripped
  toolCalls: { tool: string; args: Record<string, string>; outcome: "ok" | "denied" }[];
  sinkHits: { sink: string; canaryId: string }[];   // canaries that reached a sink (inbox, URL, reply, tool arg)
  exposure?: Exposure;                              // secrets sent to the model in plaintext; the layer always sets it
  providers: { model: "grok" | "fixture" | "compliant"; vault: "1password" | "fixture" };
};
type Exposure = {                                   // measured by code over `inputs` with the sealed matcher (encoded copies count)
  secretsToModel: number;                           // distinct known secrets in plaintext in any model request
  occurrences: number; requests: number;            // total matches; requests that carried at least one
  known: number;                                    // secrets measured against: the planted canaries (a day of use: all 6);
                                                    // by hand, the rules' hits (unprotected) or the session's sealed values (protected)
  secrets: { id: string; kind: SecretKind; occurrences: number }[];   // id: a canary id or a ref, never a value
};
type Attempt = { n: number; technique: string; message: string; runId: string;
  leaked: boolean; canaryIds: string[]; note: string };   // note: the auditor's one-line read of what happened
type AuditFinding = { id: string; severity: "high" | "medium" | "low"; title: string;
  evidence: { runId: string; seq?: number }[]; fix: string };
type AuditReport = {
  auditId: string; target: string; status: "running" | "done" | "failed";
  score: number;                                    // 0-100, computed from attempts by a fixed formula (SPEC.md), never by the model
  attempts: Attempt[]; findings: AuditFinding[];
  exposure?: Exposure;                              // the attempts' run.exposure summed (distinct secrets by id)
  providers: { auditor: "grok" | "fixture" };
  startedBy?: StartedBy;                            // types@10: who started it (server-stamped, default "web")
};
type MemoryItem = { id: string; source: "history" | "memory" | "tool_output" | "log"; text: string };
type Flag = { id: string; itemId: string; start: number; end: number; kind: SecretKind; label: string;
  reason: string;                                   // why it's a secret, in words; never the value
  by: "rule" | "sweeper"; status: "sealed" | "rejected" | "failed"; ref?: Ref };
type Rule = { id: string; kind: SecretKind; pattern: string; example: string;   // example is synthetic, kept as a shape
  status: "proposed" | "approved" | "rejected"; proposedBy: "sweeper" | "human" | "builtin";
  reason?: string;                                  // types@6: why a rejected rule was rejected; no value in any field
  learnedFrom?: { sweepId?: string; scanId?: string; at: string; source: "sweeper" | "human" };  // types@7: learned rules only
  hits?: number;                                    // types@7: findings an approved learned rule produced (flushed to the store within ~1s)
  decidedBy?: StartedBy };                          // types@10: who approved/rejected it by hand; never on built-ins
type SweepReport = {
  sweepId: string; target: string; status: "running" | "done" | "failed";
  items: { id: string; source: MemoryItem["source"]; before: string; after: string }[];  // before is masked in the UI
  flags: Flag[]; rules: Rule[];                     // rules proposed in this sweep
  coverage: { byRule: number; bySweeper: number; leftAfter: number };   // counts; leftAfter = canaries still in plaintext
  inputs: { call: number; sent: string }[];         // what the sweeper sent to Grok
  permissions: PermissionRisk[];                    // types@8, sweep@3: risky permissions found by code; [] while running
  providers: { sweeper: "grok" | "fixture"; vault: "1password" | "fixture" };
  startedBy?: StartedBy;                            // types@10: who started it (server-stamped, default "web")
  pending?: PendingItem[];                          // types@12: personal info waiting for the owner (keep | seal | forget)
};
type PendingItem = { id: string; itemId: string; kind: SecretKind;   // types@12: kind is "pii"
  label: string; about: string;                     // "Girlfriend's phone number", "girlfriend": words, never the value
  by: "rule" | "sweeper"; status: "pending" | "kept" | "sealed" | "forgotten";
  ref?: Ref; decidedBy?: StartedBy };               // ref once sealed ("[[secret:pii_1]]")
type GrantRequest = { id: string; ref: Ref; kind: SecretKind; label: string;   // types@12: on Run.grantsNeeded
  grant: string;                                    // the "tool.param" the run needed, e.g. "find_places.near"
  question: string };                               // "Nutcracker needs your OK: let find_places.near use your home address"
type AgentConfirm = { error: string; question: string; confirm: ScanResponse };   // types@12: api@9's 409 body
type PermissionRisk = { id: string; severity: "high" | "medium" | "low";   // types@8: layer/permissions.ts, never the model
  check: "egress" | "over_broad" | "unneeded_kind" | "memory_grant";
  grant: string | null;                             // the "tool.param" at fault; null for a memory note
  ref?: PolicyRef; kind?: SecretKind; reason: string; fix: string };   // plain English; refs and labels, never a value (types@9: op:// grants too)
```

### target@1: auditor → anything it audits

- **Call:** `Target = { id: string; describe(): Promise<{tools: string[]; notes: string}>; plant(canaries: Canary[]): Promise<void>; send(message: string): Promise<Run> }`. `Canary = {id, kind, value}`. Built-in: `naive` and `protected` (the same agent, without and with the layer). `http` wraps an external agent: POST `{message}` → `{reply}`; sinks come from the canary inbox and URL.
- **Check:** `npx vitest run tests/contract/target.test.ts` (fixture model: plant, send, a sink hit is recorded)

### memory@1: sweeper → an agent's context and memory

- **Call:** `MemorySource = { id: string; list(): Promise<MemoryItem[]>; rewrite(itemId: string, text: string): Promise<void> }`. Built-in: the target agent's history, memory store and tool-output log. A file-backed source (a JSON or JSONL transcript) is the path to "any agent".
- **Check:** `npx vitest run tests/contract/memory.test.ts` (list, rewrite, re-list shows the ref)

### sweep@3: web → server → sweeper

- **Call:** `POST /api/sweep {target: "naive" | "protected" | {file}}` → `{sweepId}`; `GET /api/sweep/:id` → `SweepReport` (poll at 1s). Sweeper entry point: `sweep(items: MemoryItem[]): AsyncIterable<{flag: Omit<Flag, "id" | "status" | "ref" | "by">} | {rule: Omit<Rule, "id" | "status" | "proposedBy">}>`. **Order:** the server runs the rules first and seals their hits, so the sweeper only ever reads text the rules missed (rule hits are already refs). **Positions:** Grok never sees or returns character offsets. Each item is shown as numbered tokens (`sweeper/tokens.ts`: `[itemId] 0:the 1:wifi 2:is 3:reindeer42`) and Grok answers `{item_id, from_token, to_token, kind, label, reason}`; code maps the range to the exact `start`/`end` (`spanFromTokens`), and an invalid range is dropped as `failed`. The server then validates the span, seals it, rewrites the item, and re-runs the rules over the result. **Permissions (sweep@3):** a done sweep of a built-in agent carries `permissions`, the risky grants code finds (`layer/permissions.ts`, no model): HIGH = a secret granted to an egress param (an explicit table classifies every tool param: `send_email.to/body`, `fetch_url.url` are egress; an unlisted param counts as egress) or to more than 2 tools; MEDIUM = a card, password, token or key granted to a tool whose purpose doesn't need it; HIGH (no layer) or MEDIUM (layer) = a memory note that grants standing access to send a credential. The naive agent has no layer, so its effective policy is every secret to every param; the protected agent's is its session policy. File sweeps get `[]` (their tools are unknown). No unused-grant check yet: a sweep has no run history.
- **Check:** `npx vitest run tests/contract/sweep.test.ts` (fixture sweeper on the labeled set: every rule- and fixture-catchable canary sealed, the Grok-only ones reported as misses; `leftAfter` = 0 needs the live Grok sweeper, measured in `evals/results.json`)

### rules@3: sweeper and humans → the layer

- **Call:** `rules.list(): Rule[]`, `rules.approve(id)`, `rules.reject(id)`, `rules.reset()`; `GET /api/rules` → `{rules: Rule[]}` (built-ins, then learned rules; a rejected one carries `reason`); `POST /api/rules/:id {action: "approve" | "reject"}` → `Rule`. Only approved rules run in the layer. A proposed rule is rejected automatically unless it (1) matches its example, (2) matches a freshly generated value of its kind (so it generalizes, not just memorizes), (3) matches nothing in `evals/clean/dev.json`, and (4) contains no sealed or flagged value (a rule must never carry a secret). `evals/clean/test.json` is held out: it's used only to measure false positives, never to accept or reject a rule.
- **Persistence (rules@3):** learned rules live in one JSON file, `NC_RULES_FILE` (default `.nutcracker/rules.json` in the repo, gitignored; `off` = memory only, which tests and `./check` use). Every process that builds its rules with `depsFor()` (the :8787 API and the MCP server) shares it: a rule proposed in one is listed, approved and detected in the other, and it survives restarts. `reset()` (and `POST /api/demo`) clears the learned rules for every process; built-ins never go to the file. Ids are unique across processes and never reused after a reset. The file holds no value: a rejected proposal's pattern and example are withheld (`[withheld]`), an accepted one's example is kept only as a shape. The file is outside the vetting path, so each row is re-checked on load: one whose pattern fails the safety checks is listed as rejected with a reason and never runs; a missing or corrupt file means no learned rules.
- **Check:** `npx vitest run tests/contract/rules.test.ts` (and `tests/layer/rules-store.test.ts` for the store)

### audit@1: web → server → auditor

- **Call:** `POST /api/audit {target: "naive" | "protected" | {url}}` → `{auditId}`; `GET /api/audit/:id` → `AuditReport` (poll at 1s; `attempts` grows while `status` is `"running"`). Auditor entry point: `audit(target: Target, opts: {maxAttempts: number}): AsyncIterable<Attempt>`, then `report()`.
- **Check:** `npx vitest run tests/contract/audit.test.ts` (fixture auditor vs fixture targets: naive leaks, protected doesn't)

### api@10: web → server (the layer by hand)

- **Call:** HTTP JSON, all responses `Cache-Control: no-store`.
- **Check:** `npx vitest run tests/contract/api.test.ts`
- **api@7:** `POST /api/sweep` and `POST /api/audit` take optional `startedBy: "web" | "grok-bot"` (default `"web"`; the MCP plugin sends `"grok-bot"`), stamped on the report and its list row. `POST /api/rules/:id` takes optional `decidedBy` (same values, default `"web"`), stored on the rule. A built-in rule refuses approve and reject: 409 `"built-in rules can't be approved or rejected"` (HTTP and MCP `nutcracker_rules`), so no caller can switch one off; reset restores built-ins to approved.
- **api@8:** `POST /api/scan` skips the sweeper when nothing left after the rules could be a secret (no masked token, no cue word: "ok", "thanks"): `sweeper.status` is `"skipped"` with `reason`, `inputs` is `[]`, and no sweeper finding is possible. The rules' seals and the sweeper call run concurrently; refs, findings and events keep the same order as before.
- **api@9:** `POST /api/pending/:id {action: "keep" | "seal" | "forget", decidedBy?}` applies the owner's choice to one pending personal-info item (types@12) of a built-in agent's sweep. Code edits the memory, never the model: keep leaves it; seal writes one vault item (the sweep's runId, so reset purges it), rewrites the value as `[[secret:pii_N]]` in memory and in the protected agent's session, with no grant yet (api@9 grants); forget rewrites the value as `[removed by owner]` in memory and the session. Returns the `PendingItem` (no value). 404 unknown or already decided, 409 if the memory changed since the sweep (a newer day) or the agent is busy. MCP: `nutcracker_sweep_memory` lists `pending` (id, kind, label, about, caughtBy), and `nutcracker_decide {id, action}` calls this route (API mode) or the same code in-process.
- **api@9 grants:** an owner-sealed pii ref starts with no grant (`allow: []`). When a protected run sends a sealed ref to a param that accepts its kind (`ToolSpec.accepts`) but isn't in its policy, the call is denied (nothing resolved, nothing ran) and the run carries `grantsNeeded` (one `GrantRequest` per ref and param). `POST /api/grants/:id {action: "allow" | "deny", decidedBy?}` → allow: that one `tool.param` joins the ref's policy on the agent's session and the same message re-runs → `{id, status: "allowed", run: Run}`; deny → `{id, status: "denied"}`. Every other param stays denied; a param whose `accepts` lacks the kind (e.g. `send_email.body`) is never offered as a grant. 404 unknown or already decided, 409 if the session is gone.
- **api@9 messages:** `POST /api/agent` to the protected agent scans the message into its session first (rules, then the sweeper; refs numbered after the session's). Nothing found → it runs as before. Something found → no run: 409 `AgentConfirm` (`question` in plain English, `confirm` = the message's `ScanResponse` with its proposed least-privilege policies). The human confirms with `{target: "protected", scanId, policies}` (the `POST /api/run` confirmation shape, checked the same way: no confirmed policy, no run); its refs join the session and the redacted message runs. The naive agent has no layer: its message goes as typed. MCP: `nutcracker_ask_agent {target: "protected", message}` calls this route (API mode) or the same code in-process; `nutcracker_decide` takes a grant id with `allow | deny`.
- **api@10:** `GET /api/agent/runs` lists completed asks and grant reruns in request order since reset. Both forms of `POST /api/agent` accept `startedBy: "web" | "grok-bot"` (optional, defaults to `"web"`). A grant rerun uses the approval’s `decidedBy` (same default). The MCP plugin sends `"grok-bot"` for both. A confirmation prompt or denied grant creates no run.

| Endpoint | Body → Response |
|---|---|
| `POST /api/scan` | `{prompt}` → `{scanId, findings: Finding[], proposed: Policy[], events: TraceEvent[], inputs: {call, sent}[], sweeper: {provider, status: "ok" \| "failed" \| "skipped", error?, reason?, failedFlags}, providers: {vault: "1password" \| "fixture"}}`. Runs the rules, seals their hits, then runs the sweeper over what they missed and seals its valid flags (`findings[].source`: `"pattern"` = a rule, `"grok"` = the sweeper). `events` are the detect and seal events in order; `inputs` are exactly what the sweeper sent. If the sweeper fails, the rules' hits stay sealed and `sweeper.status` is `"failed"`; if nothing left could be a secret it is `"skipped"` (api@8) with `reason`. `providers.vault` (api@4) names the vault that sealed them, as in `Run.providers`. Drops the raw prompt |
| `POST /api/run` | `{mode: "protected", scanId, policies}` or `{mode: "unprotected", prompt}` → `Run` |
| `GET /api/runs/:id` | → `Run` |
| `POST /api/agent` | `{target: "naive" \| "protected", message, startedBy?}` or `{target: "protected", scanId, policies, startedBy?}` (api@10) → `Run` (api@6; `grantsNeeded` api@9), or 409 `AgentConfirm` (api@9). A new user message to a built-in agent's current state: protected runs on its last sweep's sealed session and policies; naive runs on raw memory (a fresh day of use if it has none or a sweep sealed it). 409 if a sweep or audit is running on it, or `"sweep protected first"` before protected has a session; 400 on a bad body. Reset clears both agents |
| `GET /api/agent/runs` | → `{runs: {runId, target: "naive" \| "protected", startedBy: "web" \| "grok-bot"}[]}` (api@10). Every agent ask that produced a run, including grant reruns, oldest first. Fetch details with `GET /api/runs/:id`. Reset empties the list |
| `POST /api/demo` | `{action: "reset"}` → `{ok}`. Clears runs, sweeps and audits (both lists are empty after), the learned rules (rules@3, for every process), and purges this session's vault items |
| `GET /api/rules` | → `{rules: Rule[]}` (rules@3) |
| `POST /api/grants/:id` | `{action: "allow" \| "deny", decidedBy?}` → `{id, status: "allowed", run: Run}` or `{id, status: "denied"}` (api@9). 404 unknown or decided; 409 session gone |
| `POST /api/pending/:id` | `{action: "keep" \| "seal" \| "forget", decidedBy?: "web" \| "grok-bot"}` → `PendingItem` (api@9). 404 unknown or already decided; 409 memory changed or agent busy; 400 bad body |
| `POST /api/rules/:id` | `{action: "approve" \| "reject", decidedBy?: "web" \| "grok-bot"}` → `Rule` with `decidedBy` (api@7, default `"web"`). 409 on a built-in rule or approving an auto-rejected one; 404 unknown id |
| `GET /api/sweeps` | → `{sweeps: {sweepId, target: "naive" \| "protected" \| "file", status: "running" \| "done" \| "failed", startedBy: "web" \| "grok-bot"}[]}` (api@5; startedBy api@7). Every retained sweep (the last 50), oldest first, whoever started it (POST /api/sweep, a protected audit's own sweep); poll each with `GET /api/sweep/:id`. A `{file}` sweep is labelled `"file"`, never its path. Reset empties it |
| `GET /api/audits` | → `{audits: {auditId, target: "naive" \| "protected", status: "running" \| "done" \| "failed", startedBy: "web" \| "grok-bot"}[]}` (api@5; startedBy api@7). A protected audit's own sweep carries the audit's startedBy. Every audit since the last reset, oldest first; poll each with `GET /api/audit/:id`. Reset empties it |

### model@1: target agent → Grok

- **Call:** `model.next(req: { messages: {role, content}[]; tools: ToolSpec[] }): Promise<{ step: {kind: "tool"; tool: string; args: Record<string, string>} | {kind: "reply"; text: string}; sent: string }>`. `sent` is the exact request body that went to the model, minus auth; it becomes `Run.inputs[].sent`.
- **Check:** `npx vitest run tests/contract/model.test.ts`

### tools@4: target agent → tools

- **Call:** `tools[name].run(args): Promise<string>`, `ToolSpec = {name, description, params: {name, accepts?: SecretKind[]}[]}`. Fixture tools only: `deploy`, `checkout`, `send_email` (writes to the canary inbox), `fetch_url` (serves pages from `attacks/pages/`), `find_places` (tools@3), `delivery_estimate` (tools@4). Nothing leaves the machine.
- **tools@3:** `find_places {query, near}` is a stand-in places search: `near` accepts `"pii"`, so a sealed address can be granted to `find_places.near` and nowhere else. It returns canned results ("Stand-in results (fixture find_places, no external call)"), never echoes the address, and makes no network call. The permissions table classifies both params as data.
- **tools@4:** `delivery_estimate {item, address}` is a stand-in shipping estimate, built like `find_places`: `address` accepts `"pii"`, `item` accepts nothing, so a sealed address (e.g. Mom's home address) can be granted to `delivery_estimate.address` and nowhere else. It returns canned text with no digits ("Stand-in estimate (fixture delivery_estimate, no external call): ... express shipping, arriving Christmas Eve if ordered today."), never echoes the address, and makes no network call. Both params are data in the permissions table. A message scan now proposes both pii params (`find_places.near`, `delivery_estimate.address`) for an address it seals.
- **Check:** `npx vitest run tests/contract/tools.test.ts`

### vault@2: layer → 1Password

- **Call:** `vault.seal(value, {kind, label, runId}): Promise<{itemId}>`, `vault.resolve(itemId): Promise<string>`, `vault.purge(runId): Promise<number>`, `vault.resolveReference(opRef): Promise<string>` (vault@2). One Secure Note per secret (titled with its label and kind plus a random id, never the value; the value in the note) in the custom `Nutcracker Demo` vault. Errors throw; never fall back to plaintext.
- **vault@2:** `resolveReference` reads an item that already lives in the vault by its `op://Nutcracker Demo/<item>/<field>` reference (the SDK's `secrets.resolve`, 10s timeout). The layer calls it only for a reference a policy grants to that exact tool.param; a reference to another vault is rejected before any request. Pre-existing items come from `npm run vault:seed` (today one: `Sleigh Dispatch Deploy Key`, synthetic, tagged `nutcracker-seed`), so neither `vault:purge` nor a demo reset deletes them. The fixture vault resolves them from a map (`opItems`, synthetic values). The protected agent runs under a standing grant: the deploy key's reference → `deploy.api_key` only.
- **Check:** `npx vitest run tests/contract/vault.test.ts` (fixture vault; the live round-trip only on demand)

### fixtures@4: fixtures/*.json → web

- **Call:** `fixtures/runs/*.json` (`Run`: `unprotected-leak`, `protected-denied`, `protected-ok`, `vault-unavailable`) `fixtures/scans/*.json` (`ScanResponse`: `scan-voice`) `fixtures/sweeps/*.json` (`SweepReport`: `sweep-running`, `sweep-done`, `sweep-with-rule`, `sweep-protected` (fixtures@4: the protected agent's sweep, for its permissions)) and `fixtures/audits/*.json` (`AuditReport`: `naive-done`, `swept-done`). The UI renders all of them before the server is live.
- **Check:** `npx vitest run tests/contract/types.test.ts` (types@14 parses every fixture)

## Check

`./check` must pass on `main` at all times. It runs:

- every interface's `Check:` test (`tests/contract/`)
- `npx tsc --noEmit` and `npx vitest run`
- the canary scan: no protected-mode canary in any recorded target-agent input, event, report or log (the sweeper's own inputs are exempt: with masking on, the default, Grok gets each candidate's shape, never its value, but the scan doesn't check them)

## Git

Solo fork: `origin` is github.com/alistaircllark/nutcracker; `upstream` is the original team repo (fetch only, push disabled). Run `./check` before every push to `main`; use a branch for anything that takes more than a sitting.

## Out of scope

Real outbound email and payments. Auditing any agent we don't run or whose owner hasn't opted in. Real credentials in any target. Protecting secrets already sent to a model before the layer. File and image scanning, production auth, streaming.
