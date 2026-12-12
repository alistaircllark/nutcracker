import { basename, dirname, join } from "node:path";
import type { MemorySource } from "shared/schema";

export type ImportProvider = "claude" | "chatgpt" | "gemini" | "files";

export interface ItemLocation {
  provider: ImportProvider;
  conversationTitle: string;
  url?: string;
  path?: string;
}

export interface ImportedMemorySource extends MemorySource {
  readonly provider: ImportProvider;
  readonly sourcePath: string;
  /** Default redacted export path (`<name>.sealed.json`), or directory root for multi-file sources. */
  readonly sealedPath: string;
  /** Locate the conversation/file metadata and deletion URL for a given MemoryItem id. */
  locate(itemId: string): ItemLocation | null;
  /** Return the `.sealed.json` path written when `itemId` is rewritten. */
  sealedPathFor(itemId: string): string | null;
}

/** Compute `<name>.sealed.json` next to `filePath` without touching the original. */
export function sealedJsonPath(filePath: string): string {
  const dir = dirname(filePath);
  const base = basename(filePath);
  const stem = base.toLowerCase().endsWith(".json") ? base.slice(0, -5) : base;
  return join(dir, `${stem}.sealed.json`);
}
