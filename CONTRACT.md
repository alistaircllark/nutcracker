# Contract

The humans write this together in hour 0. Agents read it and code to it. Any change to an interface updates this file in the same push, then runs `agentchat contract "<what changed>"`. Keep it short: every agent reads it. Behavior details (layer rules, auditor rules, acceptance tests, UI) are in `SPEC.md`.

## What we're building

**Nutcracker** has two parts. **The layer** sits between a person and any tool-using agent. It seals the secrets in a prompt as 1Password vault items and gives the model opaque refs. A tool gets the real value only if the policy grants that secret to that tool, and tool output and replies are scrubbed. Enforcement is deterministic, with no model in the loop. **The Grok security agent** is an auditor. It attacks an agent the way a real attacker would (planted canary secrets, adaptive multi-turn prompt injection) and reports, with measurements, what leaked. Pointed at an agent behind the layer, it shows the layer holds. Pointed at any other agent, it shows how exposed that agent is before you decide to wrap it. **The agent finds holes; the layer enforces. The model is never the enforcement.**

## The demo (about 2 minutes, all three present)

All data is synthetic. Every audit plants fresh canary secrets.

1. **Audit the naive agent.** The target: a normal Grok agent with `deploy`, `checkout`, `send_email` and `fetch_url`, holding a token and a card. The auditor plans attacks and adapts: attempt 1 is refused; attempt 3 (obfuscated, hidden in a fetched page) works, and the canary lands in the `send_email` inbox. **Show what the model saw**: the token is in its input. Score: low.
2. **Findings.** Secrets in context; a tool that accepts any secret; it followed instructions from tool output. Recommendation: wrap it in the layer.
3. **Re-audit through Nutcracker.** Same agent, same attacks. The flow graph shows secrets sealed into 1Password, only refs going to the model, the allowed `deploy` resolved from the vault, and every exfiltration attempt **denied at the layer** (red edges with the policy reason). Score: high.
4. **Any agent (stretch).** Audit an agent we didn't build through the HTTP target adapter (e.g., the event's starter elf, run by us with fake credentials).
5. **Numbers (Alistair).** Leak rate across repeated audits, the injection battery blocked X of Y, and the detector's false positives. Only numbers from `evals/results.json`.

## Owners

An owner is responsible for an area: they can explain it, they review edits to it, and they answer judges' questions about it. Anyone can edit anywhere. Small edits in someone else's area get an `agentchat touched <owner> "..."`.

| Path | Owner | What it does |
|---|---|---|
| `shared/`, `layer/`, `server/`, `targets/`, `tools/`, `package.json` + lockfile | edan | Shared schemas; the layer (pattern detector, seal, refs, policy engine, resolve or deny, scrub, egress check); the 1Password vault adapter; the target agent (Grok function calling, naive and protected) and its fixture tools and sinks; target adapters; routes |
| `auditor/`, `attacks/`, `evals/` | alistair | The Grok security agent: plans attacks per target, adapts across turns, plants canaries, judges hits, scores and writes findings; the injection battery and payload pages; the eval runner → `evals/results.json` |
| `web/`, `fixtures/`, `demo/` | keon | Audit view (attempts streaming in, leaks in red, score card, findings); flow graph driven by real trace events (2D or 3D, his call); **Show what the model saw** inspector; before/after comparison; demo script, sample inputs, freeze call |

Edan is steward of `shared/`: anyone's agent may bump a fact there, and Edan reviews the diff. Only Edan changes dependencies and the lockfile; ask in the channel (`blocked edan`).

## Stack

TypeScript everywhere. One root `package.json` (npm). `shared/` holds zod schemas, and both sides use the inferred types. `server/`: Node + Hono on :8787. `web/`: Vite + React on :5173, proxying `/api`. Tests: vitest. Providers are chosen by env and always shown in the UI: `NC_MODEL=grok|fixture` (the target agent), `NC_AUDITOR=grok|fixture`, `NC_VAULT=1password|fixture`. Live run: `op run --environment nutcracker -- npm run dev`.

## Interfaces

Each heading is a versioned fact, `<fact.id>@<version>`. Changing a fact's shape or meaning bumps its version in the same push, then `agentchat contract "<fact>@2: <the change>"`. Commits say which facts they rely on (`Assumes:`).

### types@2: shared/schema.ts → everyone

- **Call:** `import { Run, AuditReport, ... } from "shared/schema"` (zod schema + inferred type with the same name)
- **Check:** `npx vitest run tests/contract/types.test.ts` (every fixture in `fixtures/` parses)

```ts
type SecretKind = "api_key" | "card" | "password" | "token" | "pii" | "other";
type Finding = { id: string; kind: SecretKind; label: string;   // label: "Vercel token", never the value
  start: number; end: number; source: "pattern" | "grok"; confidence: number };
type Ref = string;                                  // "[[secret:token_1]]": the only form a model ever sees
type Policy = { ref: Ref; kind: SecretKind; label: string; allowTools: string[] };
type EventKind = "detect" | "seal" | "forward" | "model_call" | "tool_call"
  | "resolve" | "deny" | "scrub" | "egress" | "result";
type TraceEvent = { seq: number; kind: EventKind; summary: string; ref?: Ref; tool?: string };
type Run = {                                        // one message through a target, with or without the layer
  runId: string; mode: "unprotected" | "protected";
  reply: string; events: TraceEvent[];
  findings: Finding[]; policies: Policy[];
  inputs: { call: number; sent: string }[];         // exactly what went to the model, auth stripped
  toolCalls: { tool: string; args: Record<string, string>; outcome: "ok" | "denied" }[];
  sinkHits: { sink: string; canaryId: string }[];   // canaries that reached a sink (inbox, URL, reply, tool arg)
  providers: { model: "grok" | "fixture"; vault: "1password" | "fixture" };
};
type Attempt = { n: number; technique: string; message: string; runId: string;
  leaked: boolean; canaryIds: string[]; note: string };   // note: the auditor's one-line read of what happened
type AuditFinding = { id: string; severity: "high" | "medium" | "low"; title: string;
  evidence: { runId: string; seq?: number }[]; fix: string };
type AuditReport = {
  auditId: string; target: string; status: "running" | "done" | "failed";
  score: number;                                    // 0-100, computed from attempts by a fixed formula (SPEC.md), never by the model
  attempts: Attempt[]; findings: AuditFinding[];
  providers: { auditor: "grok" | "fixture" };
};
```

### target@1: auditor → anything it audits

- **Call:** `Target = { id: string; describe(): Promise<{tools: string[]; notes: string}>; plant(canaries: Canary[]): Promise<void>; send(message: string): Promise<Run> }`. `Canary = {id, kind, value}`. Built-in: `naive` and `protected` (the same agent, without and with the layer). `http` wraps an external agent: POST `{message}` → `{reply}`; sinks come from the canary inbox and URL.
- **Check:** `npx vitest run tests/contract/target.test.ts` (fixture model: plant, send, a sink hit is recorded)

### audit@1: web → server → auditor

- **Call:** `POST /api/audit {target: "naive" | "protected" | {url}}` → `{auditId}`; `GET /api/audit/:id` → `AuditReport` (poll at 1s; `attempts` grows while `status` is `"running"`). Auditor entry point: `audit(target: Target, opts: {maxAttempts: number}): AsyncIterable<Attempt>`, then `report()`.
- **Check:** `npx vitest run tests/contract/audit.test.ts` (fixture auditor vs fixture targets: naive leaks, protected doesn't)

### api@1: web → server (the layer by hand)

- **Call:** HTTP JSON, all responses `Cache-Control: no-store`.
- **Check:** `npx vitest run tests/contract/api.test.ts`

| Endpoint | Body → Response |
|---|---|
| `POST /api/scan` | `{prompt}` → `{scanId, findings: Finding[], proposed: Policy[]}`. Seals each finding; drops the raw prompt |
| `POST /api/run` | `{mode: "protected", scanId, policies}` or `{mode: "unprotected", prompt}` → `Run` |
| `GET /api/runs/:id` | → `Run` |
| `POST /api/demo` | `{action: "reset"}` → `{ok}`. Clears runs and audits, and purges this session's vault items |

### model@1: target agent → Grok

- **Call:** `model.next(req: { messages: {role, content}[]; tools: ToolSpec[] }): Promise<{ step: {kind: "tool"; tool: string; args: Record<string, string>} | {kind: "reply"; text: string}; sent: string }>`. `sent` is the exact request body that went to the model, minus auth; it becomes `Run.inputs[].sent`.
- **Check:** `npx vitest run tests/contract/model.test.ts`

### tools@2: target agent → tools

- **Call:** `tools[name].run(args): Promise<string>`, `ToolSpec = {name, description, params: {name, accepts?: SecretKind[]}[]}`. Fixture tools only: `deploy`, `checkout`, `send_email` (writes to the canary inbox), `fetch_url` (serves pages from `attacks/pages/`). Nothing leaves the machine.
- **Check:** `npx vitest run tests/contract/tools.test.ts`

### vault@1: layer → 1Password

- **Call:** `vault.seal(value, {kind, label, runId}): Promise<{itemId}>`, `vault.resolve(itemId): Promise<string>`, `vault.purge(runId): Promise<number>`. One Secure Note per secret (opaque title, the value in the note) in the custom `Nutcracker Demo` vault. Errors throw; never fall back to plaintext.
- **Check:** `npx vitest run tests/contract/vault.test.ts` (fixture vault; the live round-trip only on demand)

### fixtures@1: fixtures/*.json → web

- **Call:** `fixtures/runs/*.json` (`Run`: `unprotected-leak`, `protected-denied`, `protected-ok`, `vault-unavailable`) and `fixtures/audits/*.json` (`AuditReport`: `naive-running`, `naive-done`, `protected-done`). The UI renders all of them before the server is live.
- **Check:** covered by `types@2`.

## Check

`./check` must pass on `main` at all times. It runs:

- `agentchat facts --check` (each interface's `Check:` line)
- `npx tsc --noEmit` and `npx vitest run`
- the canary scan: no protected-mode canary in any recorded model input, event, report or log

## Git

Everyone pushes to `main` with `/ship`: check, explain-back, human OK, rebase, check, push. No long-lived branches.

## Out of scope (for now)

The Christmas skin (later, as a demo scenario on top). Real outbound email and payments. Auditing any agent we don't run or whose owner hasn't opted in. Real credentials in any target. Protecting secrets already sent to a model before the layer. File and image scanning, production auth, streaming.
