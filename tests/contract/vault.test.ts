// vault@1: fixture round-trip, purge, errors throw. The live round-trip runs only with NC_VAULT=1password.
import { describe, expect, it } from "vitest";
import { createFixtureVault } from "../../layer/vault/fixture";
import { VaultError } from "../../layer/vault/types";

const meta = { kind: "token" as const, label: "Deploy token", runId: "scan_a" };

describe("vault@1 (fixture)", () => {
  it("seals and resolves a value by an opaque itemId", async () => {
    const v = createFixtureVault();
    const { itemId } = await v.seal("synthetic-value-1", meta);
    expect(itemId).not.toContain("synthetic");
    expect(await v.resolve(itemId)).toBe("synthetic-value-1");
    expect(v.ops).toMatchObject({ seal: 1, resolve: 1 });
  });

  it("purges only the items of one runId and returns the count", async () => {
    const v = createFixtureVault();
    await v.seal("a", meta);
    await v.seal("b", meta);
    const { itemId: keep } = await v.seal("c", { ...meta, runId: "scan_b" });
    expect(await v.purge("scan_a")).toBe(2);
    expect(await v.resolve(keep)).toBe("c");
  });

  it("throws VaultError on failure and for an unknown item, with no value in the message", async () => {
    const v = createFixtureVault();
    await expect(v.resolve("fx_missing")).rejects.toBeInstanceOf(VaultError);
    v.fail.seal = true;
    const err = await v.seal("synthetic-secret", meta).catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(String(err.message)).not.toContain("synthetic-secret");
  });
});

describe("vault@1 (live 1Password)", () => {
  it.todo("seal → resolve → purge round-trip in the Nutcracker Demo vault (NC_VAULT=1password; adapter not built yet)");
});
