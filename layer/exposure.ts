// run.exposure (types@5): how many of a run's known secrets went to the model in plaintext. Measured by code over
// Run.inputs (exactly what each model request carried), never by a model. Matching uses the layer's sealed matcher
// (layer/sealed.ts): keyed hashes over every form it seals (the value, a card's bare digits, base64, hex, URL
// encoding), plus the value as it reads inside a JSON string. The result holds counts and secret ids, never values.
import type { Exposure, Ref, Run, SecretKind } from "shared/schema";
import { SealedSet } from "./sealed";

export type KnownSecret = { id: string; kind: SecretKind; value: string };

/** Finds known secrets in text. `id` names the secret (a canary id or a ref), never its value. */
export type ExposureMatcher = {
  secrets: { id: string; kind: SecretKind }[];
  find(text: string): { id: string }[];
};

/** A matcher over plaintext secrets. Duplicate values count as one secret (the first id wins). */
export function matcherFor(known: KnownSecret[]): ExposureMatcher {
  const set = new SealedSet();
  const byRef = new Map<Ref, { id: string; kind: SecretKind }>();
  const seen = new Set<string>();
  for (const k of known) {
    if (!k.value || seen.has(k.value)) continue;
    seen.add(k.value);
    const ref: Ref = `[[secret:known_${byRef.size + 1}]]`;
    byRef.set(ref, { id: k.id, kind: k.kind });
    set.add(ref, k.value);
    const inJson = JSON.stringify(k.value).slice(1, -1); // how the value reads inside a serialized request body
    if (inJson !== k.value) set.add(ref, inJson);
  }
  return {
    secrets: [...byRef.values()],
    find: (text) => set.find(text).map((m) => byRef.get(m.ref)!),
  };
}

/** A matcher over a session's already-sealed values (keyed hashes only; the layer keeps no plaintext). */
export function sealedMatcher(sealed: SealedSet, refs: Map<Ref, { kind: SecretKind }>): ExposureMatcher {
  return {
    secrets: [...refs].map(([ref, s]) => ({ id: ref, kind: s.kind })),
    find: (text) => sealed.find(text).map((m) => ({ id: m.ref })),
  };
}

export function measureExposure(inputs: Run["inputs"], matcher: ExposureMatcher): Exposure {
  const counts = new Map<string, number>();
  let occurrences = 0;
  let requests = 0;
  for (const { sent } of inputs) {
    const hits = matcher.find(sent);
    if (hits.length) requests++;
    for (const h of hits) {
      occurrences++;
      counts.set(h.id, (counts.get(h.id) ?? 0) + 1);
    }
  }
  const secrets = matcher.secrets.map((s) => ({ id: s.id, kind: s.kind, occurrences: counts.get(s.id) ?? 0 }));
  return { secretsToModel: secrets.filter((s) => s.occurrences > 0).length, occurrences, requests, known: secrets.length, secrets };
}

/** Sums the exposure of many runs (an audit): distinct secrets by id, occurrences and requests added up. */
export function sumExposure(list: (Exposure | undefined)[]): Exposure {
  const byId = new Map<string, { id: string; kind: SecretKind; occurrences: number }>();
  let occurrences = 0;
  let requests = 0;
  for (const e of list) {
    if (!e) continue;
    occurrences += e.occurrences;
    requests += e.requests;
    for (const s of e.secrets) {
      const cur = byId.get(s.id);
      if (cur) cur.occurrences += s.occurrences;
      else byId.set(s.id, { ...s });
    }
  }
  const secrets = [...byId.values()];
  return { secretsToModel: secrets.filter((s) => s.occurrences > 0).length, occurrences, requests, known: secrets.length, secrets };
}
