// memory@1: an agent's context and memory as MemoryItems: its conversation history, its own memory store (notes it
// wrote), its tool-output log and its run log. The target agent reads its context from here, the sweeper reads it
// through a MemorySource, and the sweep rewrites sealed spans in place with refs.
import type { MemoryItem, MemorySource } from "shared/schema";

export type MemoryEntry = Omit<MemoryItem, "id">;

export type AgentMemory = {
  readonly id: string;
  /** Appends one item (the agent wrote a note, a tool returned output, the user said something). */
  add(source: MemoryItem["source"], text: string): MemoryItem;
  /** Replaces everything with a fresh session's items. */
  seed(entries: MemoryEntry[]): void;
  clear(): void;
  /** Copies, so callers can't change the store behind its back. */
  items(): MemoryItem[];
  /** What the agent sees as its context: one line per item, oldest first. */
  context(): string;
  source(): MemorySource;
};

export function createAgentMemory(id: string): AgentMemory {
  let items: MemoryItem[] = [];
  let n = 0;
  const mem: AgentMemory = {
    id,
    add(source, text) {
      const item = { id: `${id}-m${++n}`, source, text };
      items.push(item);
      return { ...item };
    },
    seed(entries) {
      items = [];
      n = 0;
      for (const e of entries) mem.add(e.source, e.text);
    },
    clear() {
      items = [];
      n = 0;
    },
    items: () => items.map((i) => ({ ...i })),
    context: () => items.map((i) => `[${i.source}] ${i.text}`).join("\n"),
    source: () => ({
      id,
      list: async () => mem.items(),
      async rewrite(itemId, text) {
        const item = items.find((i) => i.id === itemId);
        if (!item) throw new Error(`unknown memory item ${itemId}`);
        item.text = text;
      },
    }),
  };
  return mem;
}
