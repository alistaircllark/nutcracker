// sweep@2: rules first, then the sweeper on what they missed, then seal and rewrite. Placeholder: the server side
// (POST /api/sweep, GET /api/sweep/:id) isn't built yet; alistair's sweep() exists in sweeper/.
import { describe, it } from "vitest";

describe("sweep@2", () => {
  it.todo("not built yet: fixture sweeper on the labeled set flags every planted canary, leftAfter = 0");
  it.todo("not built yet: an out-of-range token span is failed, nothing sealed or rewritten");
  it.todo("not built yet: POST /api/sweep → {sweepId}; GET /api/sweep/:id → SweepReport, no-store");
});
