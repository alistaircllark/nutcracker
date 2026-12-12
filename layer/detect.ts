// The layer's detector: detect(text) → Finding[]. Patterns always run (deterministic). Grok contextual detection
// is a later, cut-first addition (SPEC.md "Build order and cuts").
import type { Detect } from "shared/schema";
import { detectPatterns } from "./patterns";

export const detectWithPatterns: Detect = async (text) => detectPatterns(text);
