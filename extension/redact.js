// Pure helpers shared by the content script and the tests. No DOM, no network.
// A scan (api@4 ScanResponse) gives `findings` (start/end in the text we sent) and `proposed` (one policy per
// sealed secret, with its ref). Both are sorted by where the secret starts, so findings[i] pairs with proposed[i].
(function (root) {
  /** Pair each finding with its ref. Returns null when the response can't be paired safely. */
  function pair(text, scan) {
    const findings = (scan && scan.findings) || [];
    const proposed = (scan && scan.proposed) || [];
    if (findings.length !== proposed.length) return null;
    const out = [];
    let prevEnd = 0;
    for (let i = 0; i < findings.length; i++) {
      const f = findings[i];
      const p = proposed[i];
      const okSpan = Number.isInteger(f.start) && Number.isInteger(f.end) && f.start >= prevEnd && f.end > f.start && f.end <= text.length;
      const okRef = p && typeof p.ref === "string" && /^\[\[secret:[a-z_]+_\d+\]\]$/.test(p.ref) && p.kind === f.kind;
      if (!okSpan || !okRef) return null;
      out.push({ start: f.start, end: f.end, value: text.slice(f.start, f.end), ref: p.ref, kind: f.kind, label: f.label, by: f.source === "grok" ? "grok" : "rule" });
      prevEnd = f.end;
    }
    return out;
  }

  /** The text with every paired secret replaced by its ref. */
  function rewrite(text, pairs) {
    let out = text;
    for (const p of [...pairs].sort((a, b) => b.start - a.start)) out = out.slice(0, p.start) + p.ref + out.slice(p.end);
    return out;
  }

  /** The sealed values that are still present in `text` (must be empty before a message is allowed out). */
  function leftovers(text, pairs) {
    return pairs.filter((p) => text.includes(p.value));
  }

  const api = { pair, rewrite, leftovers };
  root.NutcrackerRedact = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
