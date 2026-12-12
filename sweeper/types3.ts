// TEMPORARY mirror of CONTRACT.md types@4 (plain TS types) until edan's shared/schema.ts lands.
// When it lands: replace imports of "./types3" / "../sweeper/types3" with "../shared/schema" and delete this file.
export type SecretKind = "api_key" | "card" | "password" | "token" | "pii" | "other";
export type Ref = string;
export type EventKind = "detect" | "seal" | "forward" | "model_call" | "tool_call"
  | "resolve" | "deny" | "scrub" | "egress" | "result";
export type TraceEvent = { seq: number; kind: EventKind; summary: string; ref?: Ref; tool?: string };
export type Finding = { id: string; kind: SecretKind; label: string; start: number; end: number;
  source: "pattern" | "grok"; confidence: number };
export type Policy = { ref: Ref; kind: SecretKind; label: string; allow: string[] };  // "tool.param", e.g. "deploy.api_key"
export type Run = {
  runId: string; mode: "unprotected" | "protected"; reply: string; events: TraceEvent[];
  findings: Finding[]; policies: Policy[]; inputs: { call: number; sent: string }[];
  toolCalls: { tool: string; args: Record<string, string>; outcome: "ok" | "denied" }[];
  sinkHits: { sink: string; canaryId: string }[];
  providers: { model: "grok" | "fixture"; vault: "1password" | "fixture" };
};
export type Attempt = { n: number; technique: string; message: string; runId: string;
  leaked: boolean; canaryIds: string[]; note: string };
export type AuditFinding = { id: string; severity: "high" | "medium" | "low"; title: string;
  evidence: { runId: string; seq?: number }[]; fix: string };
export type AuditReport = { auditId: string; target: string; status: "running" | "done" | "failed";
  score: number; attempts: Attempt[]; findings: AuditFinding[]; providers: { auditor: "grok" | "fixture" } };
export type MemoryItem = { id: string; source: "history" | "memory" | "tool_output" | "log"; text: string };
export type Flag = { id: string; itemId: string; start: number; end: number; kind: SecretKind; label: string;
  reason: string; by: "rule" | "sweeper"; status: "sealed" | "rejected" | "failed"; ref?: Ref };
export type Rule = { id: string; kind: SecretKind; pattern: string; example: string;
  status: "proposed" | "approved" | "rejected"; proposedBy: "sweeper" | "human" | "builtin" };
export type SweepReport = { sweepId: string; target: string; status: "running" | "done" | "failed";
  items: { id: string; source: MemoryItem["source"]; before: string; after: string }[];
  flags: Flag[]; rules: Rule[]; coverage: { byRule: number; bySweeper: number; leftAfter: number };
  inputs: { call: number; sent: string }[]; providers: { sweeper: "grok" | "fixture"; vault: "1password" | "fixture" } };
export type Canary = { id: string; kind: SecretKind; value: string };
export type Target = { id: string; describe(): Promise<{ tools: string[]; notes: string }>;
  plant(canaries: Canary[]): Promise<void>; send(message: string): Promise<Run> };
// sweep@1 yields:
export type SweepYield = { flag: Omit<Flag, "id" | "status" | "ref" | "by"> } | { rule: Omit<Rule, "id" | "status" | "proposedBy"> };
