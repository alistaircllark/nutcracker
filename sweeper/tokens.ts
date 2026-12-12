// Grok can't count characters, so it never sees offsets. Each item is shown as numbered tokens and the
// sweeper answers with a token range; code maps that range back to an exact character span.
export type Token = { i: number; start: number; end: number; text: string };

const TOKEN = /[A-Za-z0-9]+|[^\sA-Za-z0-9]/gu;   // u: emoji stay whole (split surrogates break JSON)

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    out.push({ i: out.length, start: m.index!, end: m.index! + m[0].length, text: m[0] });
  }
  return out;
}

/** Render an item for the model: `[itemId] 0:the 1:wifi 2:is 3:reindeer42`. */
export function renderItem(itemId: string, source: string, text: string): string {
  const toks = tokenize(text).map((t) => `${t.i}:${t.text}`);
  return `[${itemId}] (${source}) ${toks.join(" ")}`;
}

/** Token range (inclusive) → exact char span, trimmed of quotes/brackets/punctuation at the edges. null if invalid. */
export function spanFromTokens(text: string, from: number, to: number): { start: number; end: number } | null {
  const toks = tokenize(text);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= toks.length) return null;
  let start = toks[from].start;
  let end = toks[to].end;
  const raw = text.slice(start, end);
  const lead = raw.length - raw.replace(/^[\s"'`,;:()[\]{}<>]+/, "").length;
  const trail = raw.length - raw.replace(/[\s"'`,;:()[\]{}<>]+$/, "").length;
  start += lead;
  end -= trail;
  if (end <= start) return null;
  return { start, end };
}
