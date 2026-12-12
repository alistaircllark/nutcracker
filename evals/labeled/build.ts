// Regenerate with node evals/labeled/build.ts
import { writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import type { MemoryItem, SecretKind } from "../../sweeper/types3"

const secret = (kind: SecretKind, label: string, value: string, catchableByRule = false) =>
  ({ kind, label, value, catchableByRule })
type Piece = ReturnType<typeof secret>
type Span = Omit<Piece, "value"> & { itemId: string; start: number; end: number }
type Row = [MemoryItem["source"], ...(string | Piece)[]]

export const expectedValues: string[] = []
function scenario(name: string, ...rows: Row[]) {
  const secrets: Span[] = []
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
        expectedValues.push(value)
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
export const memorySet = [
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(new URL("./memory-set.json", import.meta.url), JSON.stringify(memorySet, null, 2) + "\n")
}
