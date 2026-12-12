import { REF_PATTERN } from "../shared/schema";
import { maskedTokenSet } from "../sweeper/mask";
import { tokenize } from "../sweeper/tokens";

export function result(text: string, structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text", text }], structuredContent };
}

// Mask residual candidates defensively, preserving the layer's opaque references.
export function maskCandidates(text: string) {
  return text.split(new RegExp(`(${REF_PATTERN.source})`, "g")).map((part, i) => {
    if (i % 2) return part;
    const tokens = tokenize(part);
    const hidden = maskedTokenSet(tokens);
    let out = "", at = 0;
    for (const t of tokens) {
      if (!hidden.has(t.i)) continue;
      out += part.slice(at, t.start) + "[masked]";
      at = t.end;
    }
    return out + part.slice(at);
  }).join("");
}
