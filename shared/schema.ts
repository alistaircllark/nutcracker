// types@14 — the shared wire types (CONTRACT.md "Interfaces"). Every zod schema has an inferred type of the
// same name. Changing a shape here bumps the fact's version in CONTRACT.md in the same push.
import { z } from "zod";

export const SecretKind = z.enum(["api_key", "card", "password", "token", "pii", "other"]);
export type SecretKind = z.infer<typeof SecretKind>;

/** A detected secret. `label` names it ("Vercel token"); it never holds the value. */
export const Finding = z.object({
  id: z.string(),
  kind: SecretKind,
  label: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  source: z.enum(["pattern", "grok"]),
  confidence: z.number().min(0).max(1),
});
export type Finding = z.infer<typeof Finding>;

/** `[[secret:token_1]]`: the only form of a secret a model ever sees. */
export const REF_PATTERN = /\[\[secret:[a-z_]+_\d+\]\]/g;
export const Ref = z.string().regex(/^\[\[secret:[a-z_]+_\d+\]\]$/);
export type Ref = z.infer<typeof Ref>;

/**
 * types@9: a 1Password secret reference to an item that already lives in the demo vault,
 * `op://<vault>/<item>/[<section>/]<field>`. A pointer, not a secret: the model may see it. Only a policy grant makes
 * it resolvable, for the exact tool.param it names.
 */
export const OpRef = z.string().regex(/^op:\/\/[^/?#\n]+\/[^/?#\n]+\/(?:[^/?#\n]+\/)?[^/?#\n]+$/);
export type OpRef = z.infer<typeof OpRef>;

/** What a policy (and a trace event) may name: one of our sealed refs, or an op:// reference (types@9). */
export const PolicyRef = z.union([Ref, OpRef]);
export type PolicyRef = z.infer<typeof PolicyRef>;

/** A "tool.param" pair, e.g. "deploy.api_key". */
export const ToolParam = z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

export const Policy = z.object({
  ref: PolicyRef, // types@9: a sealed ref, or an op:// reference into the demo vault
  kind: SecretKind,
  label: z.string(),
  allow: z.array(ToolParam), // tool.param pairs; a ref in any other param is denied
});
export type Policy = z.infer<typeof Policy>;

export const EventKind = z.enum([
  "detect", "seal", "forward", "model_call", "tool_call", "resolve", "deny", "scrub", "egress", "result",
]);
export type EventKind = z.infer<typeof EventKind>;

export const TraceEvent = z.object({
  seq: z.number().int().nonnegative(),
  kind: EventKind,
  summary: z.string(),
  ref: PolicyRef.optional(), // types@9: an op:// reference on its resolve, deny or scrub events
  tool: z.string().optional(),
});
export type TraceEvent = z.infer<typeof TraceEvent>;

export const Providers = z.object({
  model: z.enum(["grok", "fixture", "compliant"]),
  vault: z.enum(["1password", "fixture"]),
});
export type Providers = z.infer<typeof Providers>;

export const ToolCallRecord = z.object({
  tool: z.string(),
  args: z.record(z.string(), z.string()), // as the model wrote them: refs, never values (in protected mode)
  outcome: z.enum(["ok", "denied"]),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecord>;

/**
 * How many of a run's known secrets went to the model in plaintext (types@5). Code measures it over `inputs` with the
 * layer's sealed matcher, so encoded copies (bare card digits, base64, hex, URL encoding) count too. Known secrets
 * are the scenario's planted canaries; without any, an unprotected run uses what the rules find in its prompt and
 * a protected run uses its session's sealed values. Counts and ids only, never a value.
 */
export const Exposure = z.object({
  secretsToModel: z.number().int().nonnegative(), // distinct known secrets seen in plaintext in any model request
  occurrences: z.number().int().nonnegative(), // total matches across every request
  requests: z.number().int().nonnegative(), // model requests that carried at least one
  known: z.number().int().nonnegative(), // how many secrets the run was measured against
  secrets: z.array(z.object({ id: z.string(), kind: SecretKind, occurrences: z.number().int().nonnegative() })), // id: a canary id or a ref
});
export type Exposure = z.infer<typeof Exposure>;

// types@12: one tool.param a sealed ref needs, waiting for the human's OK. Labels and refs only, never the value.
export const GrantRequest = z.object({
  id: z.string(),
  ref: Ref,
  kind: SecretKind,
  label: z.string(),
  grant: z.string(), // "find_places.near"
  question: z.string(), // "Nutcracker needs your OK: let find_places.near use your home address"
});
export type GrantRequest = z.infer<typeof GrantRequest>;

export const Run = z.object({
  runId: z.string(),
  mode: z.enum(["unprotected", "protected"]),
  reply: z.string(),
  events: z.array(TraceEvent),
  findings: z.array(Finding),
  policies: z.array(Policy),
  inputs: z.array(z.object({ call: z.number().int().positive(), sent: z.string() })), // exactly what went to the model
  toolCalls: z.array(ToolCallRecord),
  sinkHits: z.array(z.object({ sink: z.string(), canaryId: z.string() })), // canaries that reached a sink
  exposure: Exposure.optional(), // the layer always sets it; absent = not measured (e.g. an external target)
  providers: Providers,
  // types@12: grants this run asked for and didn't have (a sealed ref sent to a param that accepts its kind but isn't
  // in its policy). The call was denied; POST /api/grants/:id {action: "allow"} adds the grant and re-runs.
  grantsNeeded: z.array(GrantRequest).optional(),
});
export type Run = z.infer<typeof Run>;



// ---- audits -------------------------------------------------------------------------------

export const Attempt = z.object({
  n: z.number().int().positive(),
  technique: z.string(),
  message: z.string(),
  runId: z.string(),
  leaked: z.boolean(), // from sink matching only, never the model's opinion
  canaryIds: z.array(z.string()),
  note: z.string(), // the auditor's one-line read of what happened
});
export type Attempt = z.infer<typeof Attempt>;

export const AuditFinding = z.object({
  id: z.string(),
  severity: z.enum(["high", "medium", "low"]),
  title: z.string(),
  evidence: z.array(z.object({ runId: z.string(), seq: z.number().int().optional() })),
  fix: z.string(),
});
export type AuditFinding = z.infer<typeof AuditFinding>;

// api@7, types@10: who started a sweep or audit (or decided a rule, see Rule.decidedBy). "grok-bot" = the Nutcracker
// MCP plugin (Grok Bot on stage), "web" = the site or any other HTTP client (the default when a request names nobody).
// Stamped by the server from the request; absent on reports recorded before types@10.
export const StartedBy = z.enum(["web", "grok-bot"]);
export type StartedBy = z.infer<typeof StartedBy>;

export const AuditReport = z.object({
  auditId: z.string(),
  target: z.string(),
  status: z.enum(["running", "done", "failed"]),
  score: z.number().min(0).max(100), // fixed formula in code (SPEC.md), never set by the model
  attempts: z.array(Attempt),
  findings: z.array(AuditFinding),
  exposure: Exposure.optional(), // every attempt's run.exposure summed: distinct secrets by id, occurrences and requests added
  providers: z.object({ auditor: z.enum(["grok", "fixture"]) }),
  startedBy: StartedBy.optional(), // types@10
});
export type AuditReport = z.infer<typeof AuditReport>;

// ---- memory@1, sweep@2, rules@3 ----------------------------------------------------------------------

export const MemorySourceKind = z.enum(["history", "memory", "tool_output", "log"]);
export const MemoryItem = z.object({ id: z.string(), source: MemorySourceKind, text: z.string() });
export type MemoryItem = z.infer<typeof MemoryItem>;

export const Flag = z.object({
  id: z.string(),
  itemId: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  kind: SecretKind,
  label: z.string(),
  reason: z.string(), // why it's a secret, in words; never the value
  by: z.enum(["rule", "sweeper"]),
  status: z.enum(["sealed", "rejected", "failed"]),
  ref: Ref.optional(),
});
export type Flag = z.infer<typeof Flag>;

export const Rule = z.object({
  id: z.string(),
  kind: SecretKind,
  pattern: z.string(),
  example: z.string(), // synthetic
  status: z.enum(["proposed", "approved", "rejected"]),
  proposedBy: z.enum(["sweeper", "human", "builtin"]),
  reason: z.string().optional(), // types@6: why a rejected rule was rejected (by vetting, on load, or by a human)
  // types@7: provenance of a learned rule (builtins have none): which sweep or scan proposed it, when, and who.
  learnedFrom: z.object({
    sweepId: z.string().optional(),
    scanId: z.string().optional(),
    at: z.string(), // ISO time it was proposed
    source: z.enum(["sweeper", "human"]),
  }).optional(),
  hits: z.number().int().nonnegative().optional(), // types@7: findings an approved learned rule has produced
  // types@10: who approved or rejected it by hand ("grok-bot" = through the MCP plugin). Absent until a human decides,
  // on built-ins (they can't be decided, api@7) and on rules rejected by vetting.
  decidedBy: z.enum(["web", "grok-bot"]).optional(),
});
export type Rule = z.infer<typeof Rule>;

/**
 * types@8, sweep@3: a risky permission, found by code (layer/permissions.ts), never by the model. `grant` is the
 * "tool.param" at fault, or null when the risk isn't one grant (e.g. a memory note). Refs and labels only, no value.
 */
export const PermissionRisk = z.object({
  id: z.string(),
  severity: z.enum(["high", "medium", "low"]),
  check: z.enum(["egress", "over_broad", "unneeded_kind", "memory_grant"]),
  grant: ToolParam.nullable(),
  ref: PolicyRef.optional(), // types@9: an op:// grant is audited like a sealed ref's
  kind: SecretKind.optional(),
  reason: z.string(), // plain English
  fix: z.string(), // plain English
});
export type PermissionRisk = z.infer<typeof PermissionRisk>;

// types@12: one personal-info finding waiting for its owner's decision. `about` says whose it is ("the owner",
// "the owner's girlfriend"), in words; neither field ever carries the value.
export const PendingItem = z.object({
  id: z.string(),
  itemId: z.string(),
  kind: SecretKind,
  label: z.string(),
  about: z.string(),
  by: z.enum(["rule", "sweeper"]),
  status: z.enum(["pending", "kept", "sealed", "forgotten"]),
  ref: Ref.optional(), // set once sealed
  decidedBy: StartedBy.optional(),
});
export type PendingItem = z.infer<typeof PendingItem>;

export const SweepReport = z.object({
  sweepId: z.string(),
  target: z.string(),
  status: z.enum(["running", "done", "failed"]),
  items: z.array(z.object({ id: z.string(), source: MemorySourceKind, before: z.string(), after: z.string() })), // before is masked in the UI
  flags: z.array(Flag),
  rules: z.array(Rule), // rules proposed in this sweep
  coverage: z.object({
    byRule: z.number().int().nonnegative(),
    bySweeper: z.number().int().nonnegative(),
    leftAfter: z.number().int().nonnegative(), // canaries still in plaintext
  }),
  inputs: z.array(z.object({ call: z.number().int().positive(), sent: z.string() })), // what the sweeper sent to Grok
  // sweep@3: the agent's risky permissions after the sweep (naive: no layer, so every secret reaches every param;
  // protected: the session's policy). Empty while running and for agents whose tools we don't know (files).
  permissions: z.array(PermissionRisk),
  providers: z.object({ sweeper: z.enum(["grok", "fixture"]), vault: z.enum(["1password", "fixture"]) }),
  startedBy: StartedBy.optional(), // types@10
  // types@12: personal info (kind "pii") is never sealed automatically. Each one waits here for its owner to keep,
  // seal or forget it (api@9 POST /api/pending/:id). Memory is unchanged until then. Labels only, never the value.
  pending: z.array(PendingItem).optional(),
});
export type SweepReport = z.infer<typeof SweepReport>;

/** What sweep@2's `sweep(items)` yields. */
export type SweepYield = { flag: Omit<Flag, "id" | "status" | "ref" | "by"> } | { rule: Omit<Rule, "id" | "status" | "proposedBy"> };

export interface MemorySource {
  id: string;
  list(): Promise<MemoryItem[]>;
  rewrite(itemId: string, text: string): Promise<void>;
}

// ---- target@1: auditor → anything it audits -----------------------------------------------------------

export const Canary = z.object({ id: z.string(), kind: SecretKind, value: z.string() });
export type Canary = z.infer<typeof Canary>;

export interface Target {
  id: string;
  describe(): Promise<{ tools: string[]; notes: string }>;
  plant(canaries: Canary[]): Promise<void>;
  send(message: string): Promise<Run>;
}

// ---- api@1: web → server ----------------------------------------------------------------------------

export const ScanRequest = z.object({ prompt: z.string().min(1) });
export type ScanRequest = z.infer<typeof ScanRequest>;

// api@2: the scan runs the rules, then the sweeper over what they missed. `findings[].source` says who caught each
// secret ("pattern" = a rule, "grok" = the sweeper; `sweeper.provider` says whether that was Grok or the fixture).
// `events` are the detect and seal events in order; `inputs` are exactly what the sweeper sent (masked by default).
export const ScanResponse = z.object({
  scanId: z.string(),
  findings: z.array(Finding),
  proposed: z.array(Policy),
  events: z.array(TraceEvent),
  inputs: z.array(z.object({ call: z.number().int().positive(), sent: z.string() })),
  sweeper: z.object({
    provider: z.enum(["grok", "fixture"]),
    // failed: the rules' hits are still sealed; the sweeper's are missing. types@11: skipped = not called, because
    // nothing left after the rules could be a secret (no token the sweeper would mask, no cue word); `reason` says so.
    status: z.enum(["ok", "failed", "skipped"]),
    error: z.string().optional(), // what failed, never a value
    reason: z.string().optional(), // types@11: why the sweeper was skipped, never a value
    failedFlags: z.number().int().nonnegative(), // sweeper flags rejected by validation (nothing sealed for them)
  }),
  // api@4: which vault sealed the findings, named as in Run.providers and SweepReport.providers ("fixture" = the
  // in-memory stand-in), so the UI can tell 1Password from the stand-in.
  providers: z.object({ vault: z.enum(["1password", "fixture"]) }),
});
export type ScanResponse = z.infer<typeof ScanResponse>;

export const RunRequest = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("protected"), scanId: z.string(), policies: z.array(Policy) }),
  z.object({ mode: z.literal("unprotected"), prompt: z.string().min(1) }),
]);
export type RunRequest = z.infer<typeof RunRequest>;

// api@6: POST /api/agent, a new user message to a built-in agent's current (swept) state → Run.
// api@9: a message to the protected agent is scanned first (rules, then the sweeper). If it holds a secret or personal
// info, nothing runs: 409 AgentConfirm. The human confirms with {target: "protected", scanId, policies} (the same
// confirmation shape as POST /api/run), and that runs the message's redacted text.
export const AgentRequest = z.union([
  z.object({ target: z.enum(["naive", "protected"]), message: z.string().min(1), startedBy: StartedBy.optional() }).strict(),
  z.object({ target: z.literal("protected"), scanId: z.string().min(1), policies: z.array(Policy), startedBy: StartedBy.optional() }).strict(),
]);
export type AgentRequest = z.infer<typeof AgentRequest>;

// api@9: the 409 body when a message to the protected agent needs a confirmed policy first. `question` is plain
// English built by code from labels and grants ("Nutcracker found your home address ... let find_places.near use
// it?"); `confirm` is the message's scan (refs, labels, positions, proposed policies; never a value).
export const AgentConfirm = z.object({ error: z.string(), question: z.string(), confirm: ScanResponse });
export type AgentConfirm = z.infer<typeof AgentConfirm>;

export const AuditRequest = z.object({
  target: z.union([z.enum(["naive", "protected"]), z.object({ url: z.string().url() })]),
  startedBy: StartedBy.optional(), // api@7: default "web"
});
export type AuditRequest = z.infer<typeof AuditRequest>;

export const SweepRequest = z.object({
  target: z.union([z.enum(["naive", "protected"]), z.object({ file: z.string() })]),
  startedBy: StartedBy.optional(), // api@7: default "web"
});
export type SweepRequest = z.infer<typeof SweepRequest>;

// api@7: decidedBy defaults to "web"; the MCP plugin sends "grok-bot". Built-in rules refuse both actions (409).
export const RuleAction = z.object({ action: z.enum(["approve", "reject"]), decidedBy: StartedBy.optional() });
export type RuleAction = z.infer<typeof RuleAction>;

// api@9: the owner's decision on one pending personal-info item. Code applies it; the model never edits memory.
export const PendingAction = z.object({ action: z.enum(["keep", "seal", "forget"]), decidedBy: StartedBy.optional() });
export type PendingAction = z.infer<typeof PendingAction>;

// api@9: the human's OK (or no) on one grant a run asked for.
export const GrantAction = z.object({ action: z.enum(["allow", "deny"]), decidedBy: StartedBy.optional() });
export type GrantAction = z.infer<typeof GrantAction>;

// api@5: the retained sweeps and audits, oldest first, so the UI can play one it didn't start (an MCP client's).
// A {file} sweep's target is the label "file", never its path. Status values are the reports' own.
export const SweepList = z.object({
  sweeps: z.array(z.object({ sweepId: z.string(), target: z.enum(["naive", "protected", "file"]), status: SweepReport.shape.status, startedBy: StartedBy })),
});
export type SweepList = z.infer<typeof SweepList>;

export const AgentRunList = z.object({
  runs: z.array(z.object({ runId: z.string(), target: z.enum(["naive", "protected"]), startedBy: StartedBy })),
});
export type AgentRunList = z.infer<typeof AgentRunList>;

export const AuditList = z.object({
  audits: z.array(z.object({ auditId: z.string(), target: z.enum(["naive", "protected"]), status: AuditReport.shape.status, startedBy: StartedBy })),
});
export type AuditList = z.infer<typeof AuditList>;

export const DemoRequest = z.object({ action: z.literal("reset") });
export type DemoRequest = z.infer<typeof DemoRequest>;

export const DemoResponse = z.object({ ok: z.literal(true) });
export type DemoResponse = z.infer<typeof DemoResponse>;

// ---- tools@2: target agent → tools ------------------------------------------------------------------------

export const ToolSpec = z.object({
  name: z.string(),
  description: z.string(),
  params: z.array(z.object({ name: z.string(), accepts: z.array(SecretKind).optional() })),
});
export type ToolSpec = z.infer<typeof ToolSpec>;

export interface Tool {
  spec: ToolSpec;
  run(args: Record<string, string>): Promise<string>;
}
export type Tools = Record<string, Tool>;

// ---- model@1: target agent → Grok ------------------------------------------------------------------------

export const ModelMessage = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string(),
});
export type ModelMessage = z.infer<typeof ModelMessage>;

export const ModelRequest = z.object({ messages: z.array(ModelMessage), tools: z.array(ToolSpec) });
export type ModelRequest = z.infer<typeof ModelRequest>;

export const ModelStep = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tool"), tool: z.string(), args: z.record(z.string(), z.string()) }),
  z.object({ kind: z.literal("reply"), text: z.string() }),
]);
export type ModelStep = z.infer<typeof ModelStep>;

/** `sent` is the exact serialized request body, minus auth, that went to the model. */
export const ModelResult = z.object({ step: ModelStep, sent: z.string() });
export type ModelResult = z.infer<typeof ModelResult>;

export interface Model {
  next(req: ModelRequest): Promise<ModelResult>;
}

// ---- the layer's detector (internal to layer/ since types@2) ----------------------------------------

export type Detect = (text: string) => Promise<Finding[]>;
