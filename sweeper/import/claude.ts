// Claude data export (`conversations.json`) → memory@1 MemorySource.
// Schema: array of { uuid, name, created_at, chat_messages: [{ uuid, sender, text, content?: [{type:"text", text}], created_at }] }
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { MemoryItem } from "shared/schema";
import { sealedJsonPath, type ImportedMemorySource, type ItemLocation } from "./types";

export interface ClaudeContentBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface ClaudeMessage {
  uuid?: string;
  sender?: "human" | "assistant" | string;
  text?: string;
  content?: ClaudeContentBlock[];
  created_at?: string;
  [key: string]: unknown;
}

export interface ClaudeConversation {
  uuid: string;
  name?: string | null;
  created_at?: string;
  chat_messages?: ClaudeMessage[];
  [key: string]: unknown;
}

interface ClaudeEntryRef {
  item: MemoryItem;
  convIdx: number;
  msgIdx: number;
  location: ItemLocation;
}

export function isClaudeExport(data: unknown): data is ClaudeConversation[] {
  if (!Array.isArray(data) || data.length === 0) return false;
  const first = data.find((x) => x !== null && typeof x === "object") as Record<string, unknown> | undefined;
  return Boolean(first && Array.isArray(first.chat_messages));
}

function extractClaudeText(msg: ClaudeMessage): string {
  if (typeof msg.text === "string" && msg.text.trim().length > 0) {
    return msg.text;
  }
  if (Array.isArray(msg.content)) {
    const parts: string[] = [];
    for (const block of msg.content) {
      if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
        if (block.text.length > 0) parts.push(block.text);
      }
    }
    if (parts.length > 0) return parts.join("\n");
  }
  return "";
}

export function parseClaudeExport(conversations: ClaudeConversation[], absPath?: string): {
  items: MemoryItem[];
  locations: Map<string, ItemLocation>;
  refs: Map<string, ClaudeEntryRef>;
} {
  const items: MemoryItem[] = [];
  const locations = new Map<string, ItemLocation>();
  const refs = new Map<string, ClaudeEntryRef>();

  for (let convIdx = 0; convIdx < conversations.length; convIdx++) {
    const conv = conversations[convIdx];
    if (!conv || typeof conv !== "object" || !Array.isArray(conv.chat_messages)) continue;
    const convUuid = typeof conv.uuid === "string" && conv.uuid.length > 0 ? conv.uuid : String(convIdx);
    const title = typeof conv.name === "string" && conv.name.trim().length > 0 ? conv.name.trim() : "Untitled conversation";
    const url = `https://claude.ai/chat/${convUuid}`;

    for (let msgIdx = 0; msgIdx < conv.chat_messages.length; msgIdx++) {
      const msg = conv.chat_messages[msgIdx];
      if (!msg || typeof msg !== "object") continue;
      const text = extractClaudeText(msg);
      if (text.trim().length === 0) continue;

      const id = `claude:${convUuid}:${msgIdx}`;
      const item: MemoryItem = { id, source: "history", text };
      const location: ItemLocation = {
        provider: "claude",
        conversationTitle: title,
        url,
        ...(absPath ? { path: absPath } : {}),
      };
      items.push(item);
      locations.set(id, location);
      refs.set(id, { item, convIdx, msgIdx, location });
    }
  }

  return { items, locations, refs };
}

export function locateClaudeItem(itemId: string, conversationTitle = "", path?: string): ItemLocation | null {
  const m = /^claude:([^:]+):(\d+)$/.exec(itemId);
  if (!m) return null;
  const convUuid = m[1];
  return {
    provider: "claude",
    conversationTitle,
    url: `https://claude.ai/chat/${convUuid}`,
    ...(path ? { path } : {}),
  };
}

export async function claudeSource(filePath: string): Promise<ImportedMemorySource> {
  const absPath = resolve(filePath);
  const sealedPath = sealedJsonPath(absPath);
  const raw = await readFile(absPath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid Claude export at ${absPath}: expected a JSON array`);
  }
  const data = structuredClone(parsed) as ClaudeConversation[];
  const { items, refs } = parseClaudeExport(data, absPath);

  return {
    id: `claude:${basename(absPath)}`,
    provider: "claude",
    sourcePath: absPath,
    sealedPath,
    async list(): Promise<MemoryItem[]> {
      return items.map((it) => ({ ...it }));
    },
    async rewrite(itemId: string, text: string): Promise<void> {
      const ref = refs.get(itemId);
      if (!ref) throw new Error(`unknown memory item ${itemId}`);
      ref.item.text = text;
      const msg = data[ref.convIdx]?.chat_messages?.[ref.msgIdx];
      if (msg) {
        msg.text = text;
        if (Array.isArray(msg.content)) {
          let replacedFirst = false;
          msg.content = msg.content.flatMap((block) => {
            if (block && typeof block === "object" && block.type === "text") {
              if (!replacedFirst) {
                replacedFirst = true;
                return [{ ...block, text }];
              }
              return [];
            }
            return [block];
          });
        }
      }
      await writeFile(sealedPath, JSON.stringify(data, null, 2) + "\n", "utf8");
    },
    locate(itemId: string): ItemLocation | null {
      const ref = refs.get(itemId);
      return ref ? { ...ref.location } : null;
    },
    sealedPathFor(itemId: string): string | null {
      return refs.has(itemId) ? sealedPath : null;
    },
  };
}
