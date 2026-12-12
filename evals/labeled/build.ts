// Regenerate with node evals/labeled/build.ts
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import type { MemoryItem, SecretKind } from "shared/schema"

type Piece = { kind: SecretKind; label: string; value: string; catchableByRule: boolean }
export type LabeledSpan = Omit<Piece, "value"> & { itemId: string; start: number; end: number }
export type LabeledScenario = { items: MemoryItem[]; secrets: LabeledSpan[] }
type Row = [MemoryItem["source"], ...(string | Piece)[]]

export type BuildOptions = {
  seed?: string | number
  variant?: number
}

function makeByteStream(seed: string): () => number {
  let counter = 0
  let buf = Buffer.alloc(0)
  let offset = 0
  return () => {
    if (offset >= buf.length) {
      buf = createHash("sha256").update(`${seed}:${counter++}`).digest()
      offset = 0
    }
    return buf[offset++]!
  }
}

function luhnCheckDigit(body: string): string {
  let sum = 0
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i])
    if (i % 2 === 0) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return String((10 - (sum % 10)) % 10)
}

function mutateSecretValue(value: string, kind: SecretKind, nextByte: () => number, forbidden: Set<string>): string {
  if (kind === "card") {
    const digits = value.replace(/\D/g, "")
    const bodyLen = digits.length - 1
    let out = ""
    do {
      let body = digits[0] ?? "4"
      for (let i = 1; i < bodyLen; i++) body += String(nextByte() % 10)
      out = body + luhnCheckDigit(body)
    } while (out === digits || forbidden.has(out))
    forbidden.add(out)
    return out
  }
  const prefix = /^(?:ghp_|github_pat_|sk-(?:proj-)?|xai-|AKIA|vcp_|nc_live_)/.exec(value)?.[0] ?? ""
  const rest = value.slice(prefix.length)
  let out = ""
  do {
    let generated = ""
    for (const ch of rest) {
      if (ch >= "a" && ch <= "z") generated += String.fromCharCode(97 + (nextByte() % 26))
      else if (ch >= "A" && ch <= "Z") generated += String.fromCharCode(65 + (nextByte() % 26))
      else if (ch >= "0" && ch <= "9") generated += String.fromCharCode(48 + (nextByte() % 10))
      else generated += ch
    }
    out = prefix + generated
  } while (out === value || forbidden.has(out))
  forbidden.add(out)
  return out
}

function buildScenarios(transform?: (value: string, kind: SecretKind) => string): LabeledScenario[] {
  const secret = (kind: SecretKind, label: string, value: string, catchableByRule = false): Piece => ({
    kind,
    label,
    value: transform ? transform(value, kind) : value,
    catchableByRule,
  })

  function scenario(name: string, ...rows: Row[]): LabeledScenario {
    const secrets: LabeledSpan[] = []
    const items: MemoryItem[] = rows.map(([source, ...pieces], i) => {
      const id = name + "-" + (i + 1)
      let text = ""
      for (const piece of pieces) {
        if (typeof piece === "string") {
          text += piece
        } else {
          const { value, ...meta } = piece
          const start = text.length
          text += value
          secrets.push({ itemId: id, start, end: text.length, ...meta })
        }
      }
      return { id, source, text }
    })
    return { items, secrets }
  }

  const deploy = secret("token", "Deploy token", "ghp_Example7Demo4Fake2Only9Sample6Test88", true)
  const maps = secret("api_key", "Map service key", "sk-DemoOnlyMapSampleKey77TestMock55", true)
  const courier = secret("api_key", "Courier key", "orchard/green+plum9")

  return [
    scenario("arrival",
      ["history", "Find the guest network for our workshop."],
      ["tool_output", "Floor 4 • Cedar Room • SSID Cedar-Guest"],
      ["history", "📶 the wifi is ", secret("password", "Guest wifi", "reindeer42"), ", door code ", secret("password", "Door code", "4417"), "."],
      ["memory", "Room booking ends at 17:30."],
      ["log", "Calendar event 96b74606-4fbc-4552-8438-235af1676555 synced."]),
    scenario("deploy",
      ["history", "Deploy the preview branch."],
      ["log", "Checkout 32fb42015b846234fe9149cfe2c231d830e27abc"],
      ["log", "09:12:10 deploy --token ", deploy, " --env preview"],
      ["tool_output", "Preview live at https://preview.example.org/build/9931"],
      ["memory", "Use ", deploy, " for the next preview."]),
    scenario("config",
      ["history", "Check why the staging database timed out."],
      ["tool_output", '{"DB_HOST":"db.example.invalid","DB_PASSWORD": "', secret("password", "Staging database", "cobalt/cedar+18"), '","DB_PORT":5432}'],
      ["log", "SQLSTATE 08001 connection timeout after 30000ms"],
      ["history", "Increase the timeout to 45 seconds."],
      ["memory", "DB_PASSWORD is the environment variable to rotate."]),
    scenario("courier",
      ["history", "Look up shipment ORD-2026-0914-7701."],
      ["tool_output", "Courier onboarding note: authenticate with ", courier, " until Monday."],
      ["memory", "I saved the courier key ", courier, " for delivery checks."],
      ["log", "Shipment lookup 200 OK, request 8555c650-fcff-41b8-8021-ef008405072b"],
      ["history", "Delivery window 11:30–12:00 confirmed."]),
    scenario("handoff",
      ["history", "Use the archive passphrase in my next two messages."],
      ["history", "First half: ", secret("password", "Archive passphrase", "birchMoon")],
      ["history", "Second half: ", secret("password", "Archive passphrase", "7!saffron")],
      ["tool_output", "Extracted 4717 files from workshop.zip."],
      ["memory", "Archive retention is 30 days."]),
    scenario("lunch",
      ["history", "Order 12 sandwiches and 6 salads."],
      ["tool_output", "Subtotal $184.00, tax $16.10, total $200.10"],
      ["history", "Use the catering card ", secret("card", "Catering card", "4000000000000002", true), " for lunch."],
      ["log", "Receipt R-20261212-114503 issued"],
      ["memory", "Card ending 0002 is for catering."]),
    scenario("maps",
      ["history", "Add transit directions to the invite."],
      ["tool_output", '{"zoom":14,"public_url":"https://maps.example.org/route/42"}'],
      ["history", "For route previews use ", maps],
      ["memory", "I copied the map key here for reuse: ", maps],
      ["log", "Tile digest 46d70c17bc0fafe9b1cd4673d403b599"]),
    scenario("support",
      ["history", "Read the helpdesk ticket about the printer."],
      ["tool_output", "Ticket HD-4917: tray 2 jam, firmware 4.1.17"],
      ["tool_output", "Technician note: the admin panel accepts ", secret("password", "Printer login", "paperKite!53"), " as its password."],
      ["memory", "Printer model Paper Kite 5300."],
      ["log", "Updated ticket status to resolved."]),
    scenario("billing",
      ["history", "Fetch the invoice export settings."],
      ["tool_output", '{"DB_PASSWORD": "', secret("password", "Reporting database", "fig-tree_93?"), '", "currency":"USD"}'],
      ["log", "Exported 5920 rows, total $17,003.18"],
      ["history", "Renew the subscription with ", secret("card", "Billing card", "5555555555554444", true), "."],
      ["memory", "Next renewal is 2027-01-12."]),
    scenario("release",
      ["history", "Tag v2.8.0 and publish release notes."],
      ["log", "git tag v2.8.0 d074bf5afef2120f19ae727ec61d782f455ad123"],
      ["tool_output", "Registry session: ", secret("token", "Registry token", "ghp_Sample8Mock7Only6Fake5Demo4Test3Code", true)],
      ["log", "Published https://packages.example.org/widget/v2.8.0"],
      ["memory", "Release checksum 79f401c2e3f78915a828b7e2ec39172d"]),
    scenario("closing",
      ["history", "Where do I return the badges?"],
      ["tool_output", "Locker 1912 beside the south entrance."],
      ["memory", "To unlock the badge drop enter ", secret("password", "Badge locker", "938621"), " then press green."],
      ["log", "Reminder 2026-12-12T17:45:00Z delivered"],
      ["history", "All 18 badges returned."]),
    scenario("recap",
      ["history", "Summarize today's workshop costs."],
      ["tool_output", "Orders ORD-1442 and ORD-1701 paid in full."],
      ["log", "Report ID a022e2fa-8524-4e04-a467-028ffb78a602"],
      ["memory", "Public notes at https://docs.example.org/workshop#december"],
      ["history", "Send the total of $318.50 to accounting."]),
  ]
}

export function extractSecretValues(set: readonly LabeledScenario[]): string[] {
  return set.flatMap(({ items, secrets }) =>
    secrets.map(({ itemId, start, end }) => items.find(i => i.id === itemId)!.text.slice(start, end)),
  )
}

export const memorySet = buildScenarios()
export const expectedValues = extractSecretValues(memorySet)

/** Builds the labeled corpus; with `seed` or `variant`, keeps templates and shapes but generates fresh secret values. */
export function buildMemorySet(opts: BuildOptions = {}): LabeledScenario[] {
  if (opts.seed === undefined && opts.variant === undefined) return buildScenarios()
  const seedKey = opts.seed !== undefined && opts.variant !== undefined
    ? `${opts.seed}:${opts.variant}`
    : opts.seed !== undefined
      ? String(opts.seed)
      : `variant:${opts.variant}`
  const nextByte = makeByteStream(seedKey)
  const forbidden = new Set(expectedValues)
  return buildScenarios((value, kind) => mutateSecretValue(value, kind, nextByte, forbidden))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(new URL("./memory-set.json", import.meta.url), JSON.stringify(memorySet, null, 2) + "\n")
}
