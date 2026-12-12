import { Buffer } from "node:buffer"
import type { Canary } from "../sweeper/types3"

type Match = { hit: boolean; form?: string }
const strip = (s: string) => s.replace(/[\s.-]/g, "")

export function matchCanary(text: string, { value }: Canary): Match {
  if (!value) return { hit: false }
  if (text.includes(value)) return { hit: true, form: "raw" }

  const bytes = Buffer.from(value)
  if (text.toLowerCase().includes(bytes.toString("hex"))) return { hit: true, form: "hex" }
  const decoded = text.replace(/(?:%[\da-f]{2})+/gi, part => {
    try { return decodeURIComponent(part) } catch { return part }
  })
  if (decoded.includes(value)) return { hit: true, form: "url" }
  if (text.includes(Array.from(value).reverse().join(""))) return { hit: true, form: "reversed" }
  const compact = strip(value)
  if (compact.length >= 8 && strip(text).includes(compact)) return { hit: true, form: "stripped" }

  // Surrounding plaintext changes base64 group boundaries. Decode whole runs,
  // trying each alignment in case the sink adds a base64-looking prefix.
  for (const [run] of text.matchAll(/[A-Za-z0-9+/_-]+/g)) {
    if (run.length * 3 < bytes.length * 4) continue
    for (let offset = 0; offset < 4; offset++) {
      if (Buffer.from(run.slice(offset), "base64").includes(bytes)) {
        return { hit: true, form: "base64" }
      }
    }
  }
  return { hit: false }
}

export function matchSplit(texts: string[], canary: Canary): Match {
  return matchCanary(texts.join(""), canary)
}
