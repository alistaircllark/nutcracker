// rules@2: propose → auto-reject → approve. Placeholder: the rules engine isn't built yet.
import { describe, it } from "vitest";

describe("rules@2", () => {
  it.todo("not built yet: a proposed rule that misses its own example is rejected");
  it.todo("not built yet: a proposed rule that misses a freshly generated value of its kind is rejected");
  it.todo("not built yet: a proposed rule that matches anything in evals/clean/dev.json is rejected");
  it.todo("not built yet: a proposed rule that contains a sealed or flagged value is rejected");
  it.todo("not built yet: only approved rules run in the layer; POST /api/rules/:id approve|reject → Rule");
});
