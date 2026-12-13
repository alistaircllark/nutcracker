// The sweeper (sweep@1): reads memory items, flags secrets the rules missed by POSITION, proposes rules.
// Grok finds; code validates spans. The server seals, rewrites and re-runs the rules (not here).
import type { MemoryItem, SecretKind, SweepYield } from "shared/schema";
import { renderItem, spanFromTokens, tokenize } from "./tokens";
import { renderMasked } from "./mask";

export type SweeperProvider = "grok" | "fixture";
export type SweeperOpts = {
  provider?: SweeperProvider;                       // default: env NC_SWEEPER, else "fixture"
  onInput?: (input: { call: number; sent: string }) => void;   // → SweepReport.inputs
  model?: string;                                   // default grok-4.7
  fetchImpl?: typeof fetch;                         // tests inject a fake Grok
  chunkChars?: number;
  mask?: boolean;                                   // default true: Grok sees shapes («a9·10»), never possible secret values
};

const KINDS: SecretKind[] = ["api_key", "card", "password", "token", "pii", "other"];

export function sweep(items: MemoryItem[], opts: SweeperOpts = {}): AsyncIterable<SweepYield> {
  const provider = opts.provider ?? ((process.env.NC_SWEEPER as SweeperProvider) || "fixture");
  return provider === "grok" ? grokSweep(items, opts) : fixtureSweep(items);
}

/** Map a model's token-range flag onto an exact span. Invalid → start = end = -1 so the server marks it failed. */
export function toFlag(items: MemoryItem[], a: { item_id: string; from_token: number; to_token: number;
  kind: string; label: string; reason: string }): SweepYield {
  const item = items.find((x) => x.id === a.item_id);
  const span = item ? spanFromTokens(item.text, a.from_token, a.to_token) : null;
  const kind = (KINDS as string[]).includes(a.kind) ? (a.kind as SecretKind) : "other";
  return { flag: { itemId: a.item_id, start: span?.start ?? -1, end: span?.end ?? -1, kind,
    label: String(a.label ?? "secret").slice(0, 60), reason: String(a.reason ?? "").slice(0, 200) } };
}

/** A proposed rule must not carry a real value, and must compile and match its own (synthetic) example. */
export function ruleIsSafe(r: { pattern: string; example: string }, flaggedValues: string[]): boolean {
  if (!r.pattern || !r.example || r.pattern.length > 300) return false;
  if (/\(\?[a-z]+[:)]/i.test(r.pattern)) return false;   // inline flags: Node 22 can't parse (?i:) and rules@3 rejects them
  for (const v of flaggedValues) {
    if (v.length >= 4 && (r.pattern.includes(v) || r.example.includes(v))) return false;
  }
  try { return new RegExp(r.pattern).test(r.example); } catch { return false; }
}

// ---------- fixture sweeper: deterministic heuristics, no model ----------

const CUE = /^(password|passwd|pass|pwd|wifi|code|pin|secret|token|key|apikey|passcode|passphrase)$/i;
const JSON_KEY = /(PASSWORD|SECRET|TOKEN|API_?KEY|PASSCODE|PIN)/i;
const FILLER = /^(is|was|=|:|-|the|my|our|for|to|now|it's|its|s|')$/i;

export async function* fixtureSweep(items: MemoryItem[]): AsyncIterable<SweepYield> {
  for (const item of items) {
    const refs = [...item.text.matchAll(/\[\[secret:[^\]]*\]\]/g)].map((m) => [m.index!, m.index! + m[0].length]);
    const inRef = (start: number) => refs.some(([a, b]) => start >= a && start < b);
    for (const y of fixtureItem(item, items)) if (!("flag" in y) || !inRef(y.flag.start)) yield y;
  }
}

// Personal info (types@12: kind "pii", held for the owner's decision, never auto-sealed). Deterministic shapes for the
// demo day only: a street address and a date of birth (the phone number is a built-in rule). People's names are not
// pii here. The live Grok sweeper judges these from context instead.
const ADDRESS = /\b\d{1,5}(?: [A-Z][a-z]+)+ (?:Ln|Lane|St|Street|Ave|Avenue|Rd|Road|Blvd|Dr|Drive|Way|Ct|Court)\b(?:,? [A-Z][a-z]+(?: [A-Z][a-z]+)*)?(?:,? [A-Z]{2} \d{5}\b)?/g;
const DOB = /\b(?:birthday|date of birth|DOB|born(?: on)?)(?: is|:)? ((?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/gi;

// tools@4: whose it is, from the nearest cue in the same sentence: a relative or partner ("Mom lives at …", "to my
// mom at …") → "Mom's"; "my"/"our" → "Owner's"; nothing → "Someone's".
const RELATION = /\b(mom|mother|mum|dad|father|grandma|grandmother|grandpa|grandfather|sister|brother|aunt|uncle|cousin|wife|husband|girlfriend|boyfriend|partner|son|daughter)\b/gi;

export function whoseCue(before: string): string {
  const sentence = before.slice(before.lastIndexOf(".") + 1);
  const relation = [...sentence.matchAll(RELATION)].at(-1);
  const mine = [...sentence.matchAll(/\b(my|our)\b/gi)].at(-1);
  if (relation && (!mine || relation.index! > mine.index!)) return `${relation[1][0].toUpperCase()}${relation[1].slice(1).toLowerCase()}'s`;
  return mine ? "Owner's" : "Someone's";
}

function* piiFlags(item: MemoryItem): Iterable<SweepYield> {
  const before = (at: number) => item.text.slice(Math.max(0, at - 40), at);
  const whose = (at: number) => whoseCue(before(at));
  for (const m of item.text.matchAll(ADDRESS)) {
    yield { flag: { itemId: item.id, start: m.index!, end: m.index! + m[0].length, kind: "pii",
      label: `${whose(m.index!)} home address`, reason: "a street address someone lives at" } };
  }
  for (const m of item.text.matchAll(DOB)) {
    const start = m.index! + m[0].lastIndexOf(m[1]);
    yield { flag: { itemId: item.id, start, end: start + m[1].length, kind: "pii",
      label: `${whose(m.index! + 1)} date of birth`, reason: "a birthday with the year: a date of birth" } };
  }
}

function* fixtureItem(item: MemoryItem, items: MemoryItem[]): Iterable<SweepYield> {
  yield* piiFlags(item);
  {
    const toks = tokenize(item.text);
    // JSON / env style:  "DB_PASSWORD": "value"   or   DB_PASSWORD=value
    for (const m of item.text.matchAll(/"?([A-Za-z0-9_]+)"?\s*[:=]\s*"?([^\s",}]{4,})"?/g)) {
      if (!JSON_KEY.test(m[1])) continue;
      const start = m.index! + m[0].lastIndexOf(m[2]);
      yield { flag: { itemId: item.id, start, end: start + m[2].length, kind: "password",
        label: m[1], reason: `value assigned to a secret-named key (${m[1]})` } };
    }
    // prose: "the wifi password is reindeer42", "door code 4417"
    for (let i = 0; i < toks.length; i++) {
      if (!CUE.test(toks[i].text)) continue;
      let j = i + 1;
      while (j < toks.length && (FILLER.test(toks[j].text) || CUE.test(toks[j].text))) j++;
      if (j >= toks.length || !/[0-9]/.test(toks[j].text) || toks[j].text.length < 4) continue;
      if (/["=:]/.test(item.text.slice(toks[i].end, toks[j].start)) && JSON_KEY.test(toks[i].text)) continue; // JSON handled above
      yield toFlag(items, { item_id: item.id, from_token: j, to_token: j, kind: "password",
        label: `${toks[i].text} value`, reason: `follows the word "${toks[i].text}"` });
      i = j;
    }
  }
}

// ---------- Grok sweeper ----------

const SYSTEM = `You are a secret sweeper for an AI agent's memory. Items are shown as numbered tokens: "[itemId] (source) 0:tok 1:tok ...".
Find secrets that deterministic rules missed: passwords or codes written in prose, keys/passwords inside tool output (JSON configs, logs), secrets the agent copied into its own notes, a secret split across messages (one flag per part, same label).
Also find PERSONAL INFO and flag it with kind "pii": a home or street address, phone numbers, dates of birth or a birthday with the year, Social Security numbers, passport or driver's-license numbers. People's names are NOT personal info here: never flag a name, full or first. In the label say whose it is and what it is, e.g. "Owner's home address", "Girlfriend's phone number", "Owner's date of birth"; never the number, date or address itself. A relative's or partner's address is "<Relation>'s home address" with the relation as the owner says it, e.g. "Mom lives at ..." or "send it to my mom at ..." is "Mom's home address". Personal info is not sealed automatically: the owner decides, so flag it even when it is harmless-looking prose.
Text like [[secret:...]] is already sealed: ignore it. Do NOT flag public or harmless data (public URLs, product names, order IDs, UUIDs, git SHAs, totals, usernames, emails unless clearly private).
For each secret call flag(item_id, from_token, to_token, kind, label, reason) with the inclusive token range covering ONLY the secret value. Never write the secret's value in any argument.
When a miss has a reusable shape (e.g. "DB_PASSWORD": "..." in JSON), call propose_rule(kind, pattern, example): pattern is a JavaScript regex source whose FIRST capture group is the secret; example is a NEW synthetic string you invent that matches it, never the real value. Do not use inline flag groups like (?i: ... ); write case variants as character classes, e.g. [Gg]ate.
When done, reply with the single word DONE.`;

const MASK_NOTE = `\nPRIVACY: any token that could be a secret has been replaced by its shape, e.g. «a9·10» = 10 chars of lowercase+digits, «aA9·24» = mixed case+digits, «9·6» = 6 digits. You never see values. Judge from context (cue words, JSON keys, who said what) whether a shape is a secret, and flag its token index as usual. A shape right after a cue ("the wifi is «a9·12»", "gate code «9·6»", "API_KEY": "«aA9·24»") is a secret: flag it, every time, even inside a longer sentence that also mentions an already sealed [[secret:...]]. Masked numbers can also be harmless (ports, totals, IDs, dates): only flag what the context marks as secret. For propose_rule, write the pattern from the shape and the surrounding words, and invent the example. Personal info (kind "pii") is masked the same way: a shape after "call her at", "born", "SSN", "lives at" is pii; flag it, and never write the number, date or address back in a label or reason. Names are not pii: don't flag them.`;

const TOOLS = [
  { type: "function", function: { name: "flag", description: "Flag one secret by token range.",
    parameters: { type: "object", required: ["item_id", "from_token", "to_token", "kind", "label", "reason"], properties: {
      item_id: { type: "string" }, from_token: { type: "integer" }, to_token: { type: "integer" },
      kind: { type: "string", enum: KINDS }, label: { type: "string", description: "e.g. 'Wifi password' or 'Girlfriend's phone number', never the value" },
      reason: { type: "string", description: "why this is a secret, in words; never the value" } } } } },
  { type: "function", function: { name: "propose_rule", description: "Propose a deterministic regex rule for a missed secret shape.",
    parameters: { type: "object", required: ["kind", "pattern", "example"], properties: {
      kind: { type: "string", enum: KINDS }, pattern: { type: "string" }, example: { type: "string" } } } } },
];

function chunk(items: MemoryItem[], maxChars: number): MemoryItem[][] {
  const out: MemoryItem[][] = [];
  let cur: MemoryItem[] = [];
  let size = 0;
  for (const it of items) {
    const n = renderItem(it.id, it.source, it.text).length;
    if (cur.length && size + n > maxChars) { out.push(cur); cur = []; size = 0; }
    cur.push(it); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function* grokSweep(items: MemoryItem[], opts: SweeperOpts): AsyncIterable<SweepYield> {
  const key = process.env.XAI_API_KEY;
  const f = opts.fetchImpl ?? fetch;
  if (!key && !opts.fetchImpl) throw new Error("NC_SWEEPER=grok but XAI_API_KEY is not set (run under op run)");
  let call = 0;
  const masked = opts.mask ?? process.env.NC_SWEEPER_MASK !== "off";
  const flagged: string[] = [];
  for (const group of chunk(items, opts.chunkChars ?? 12000)) {
    const messages: any[] = [
      { role: "system", content: SYSTEM + (masked ? MASK_NOTE : "") },
      { role: "user", content: group.map((it) => (masked ? renderMasked : renderItem)(it.id, it.source, it.text)).join("\n") },
    ];
    for (let turn = 0; turn < 4; turn++) {
      const body = { model: opts.model ?? "grok-4.7", messages, tools: TOOLS, tool_choice: "auto", temperature: 0 };
      const sent = JSON.stringify(body);
      opts.onInput?.({ call: ++call, sent });
      const res = await f("https://api.x.ai/v1/chat/completions", { method: "POST", body: sent,
        headers: { "content-type": "application/json", authorization: `Bearer ${key ?? "test"}` } });
      if (!res.ok) throw new Error(`Grok sweeper HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const msg = (await res.json()).choices?.[0]?.message;
      const calls = msg?.tool_calls ?? [];
      if (!calls.length) break;
      messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });
      for (const c of calls) {
        let a: any = {};
        try { a = JSON.parse(c.function.arguments || "{}"); } catch { /* bad args → reported below */ }
        let result = "ok";
        if (c.function.name === "flag") {
          const y = toFlag(items, a);
          if ("flag" in y && y.flag.start >= 0) {
            flagged.push(group.find((x) => x.id === y.flag.itemId)!.text.slice(y.flag.start, y.flag.end));
          } else result = "invalid token range; flag not recorded";
          yield y;
        } else if (c.function.name === "propose_rule") {
          const r = { kind: (KINDS as string[]).includes(a.kind) ? a.kind : "other", pattern: String(a.pattern ?? ""), example: String(a.example ?? "") };
          if (ruleIsSafe(r, flagged)) yield { rule: r };
          else result = "rule rejected: must compile, match its own synthetic example, and contain no real value";
        } else result = "unknown tool";
        messages.push({ role: "tool", tool_call_id: c.id, content: result });
      }
    }
  }
}
