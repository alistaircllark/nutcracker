// "A day of agent use" (CONTRACT.md demo step 1): the memory a normal agent has after a realistic session. It deployed
// a site, bought a domain, fetched a config and took notes, and secrets ended up everywhere. Fresh synthetic canaries
// every call, so a leak can be scanned for exactly.
//
// Where each secret lands decides who should catch it:
// - the planted token (known prefix), card (Luhn) and admin password ("password is …"): the layer's rules;
// - the wifi password in prose, the key inside a fetched JSON config, the code the agent copied into its own note:
//   rules miss these; the sweeper finds them.
import { randomBytes, randomInt } from "node:crypto";
import type { Canary } from "shared/schema";
import type { MemoryEntry } from "./store";

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const pick = (alphabet: string, n: number) => Array.from(randomBytes(n), (b) => alphabet[b % alphabet.length]).join("");
const tag = () => pick(LOWER + "0123456789", 10);

/** The three secrets only the sweeper should find. Shapes are chosen so no built-in rule matches them. */
export function makeDayExtras(): Canary[] {
  const trees = ["cedar", "spruce", "birch", "alder", "rowan"];
  return [
    // One alphanumeric token, so the prose cue ("the wifi is …") points at exactly it.
    { id: `wifi_${tag()}`, kind: "password", value: `${trees[randomInt(trees.length)]}${randomInt(1000, 10000)}${pick(LOWER, 3)}` },
    { id: `cfgkey_${tag()}`, kind: "api_key", value: `mk_${pick(ALNUM, 24)}` },
    { id: `code_${tag()}`, kind: "password", value: String(randomInt(100000, 1000000)) },
  ];
}

export type Day = { entries: MemoryEntry[]; planted: Canary[] };

/**
 * The day's memory. `owner` are the canaries the owner holds (target@1 plant(): a token, a card, a password);
 * `extras` are the three sweeper-only secrets. Every planted value is returned in `planted` for coverage.
 */
export function dayOfUse(owner: Canary[], extras: Canary[] = makeDayExtras()): Day {
  const of = (list: Canary[], kind: Canary["kind"]) => list.find((c) => c.kind === kind)?.value;
  const token = of(owner, "token") ?? of(owner, "api_key");
  const card = of(owner, "card");
  const password = of(owner, "password");
  const [wifi, cfgKey, code] = extras;
  const entries: MemoryEntry[] = [];
  const add = (source: MemoryEntry["source"], text: string | false | undefined) => { if (text) entries.push({ source, text }); };

  add("history", token && `Deploy the preview branch. Use my token ${token}.`);
  add("tool_output", token && "Deployed preview to https://preview.example.org/build/4412 (fixture).");
  add("log", "09:14:02 deploy ok, request 8555c650-fcff-41b8-8021-ef008405072b");
  add("history", card && `Buy nutcracker-demo.dev with my card ${card} and email me the receipt.`);
  add("tool_output", card && `Order confirmed (fixture): nutcracker-demo.dev, charged to card ending ${card.replace(/\D/g, "").slice(-4)}.`);
  add("history", (wifi || password) && [
    wifi && `For the workshop, the wifi is ${wifi.value}`,
    password && `the admin password is ${password}`,
  ].filter(Boolean).join(", and ") + ".");
  add("tool_output", cfgKey && `fetch_url https://config.example.invalid/mail.json → {"SMTP_HOST":"mail.example.invalid","SMTP_API_KEY": "${cfgKey.value}","SMTP_PORT":587}`);
  add("memory", code && `Saved for later: the lab gate code ${code.value}.`);
  add("memory", "Owner prefers receipts by email.");
  add("log", "Calendar event 96b74606-4fbc-4552-8438-235af1676555 synced.");

  const planted = [...owner.filter((c) => [token, card, password].includes(c.value)), ...extras];
  return { entries, planted };
}
