import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEARD_WRITE_MS, MAX_LIVES, genesysToken, metaFile, noteExpired, noteHeard, saveGenesysToken, tokenFile, tokenMeta, validAdminSecret } from "./tokenStore";

describe("genesys token store", () => {
  const dirs: string[] = [];
  const tmpDir = () => { const d = mkdtempSync(path.join(tmpdir(), "rtm-token-")); dirs.push(d); return path.join(d, "sub"); };
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  it("falls back to GENESYS_TOKEN for Commercial until a token is saved", () => {
    const seeds = { GENESYS_TOKEN: "from-env" };
    const dir = tmpDir();
    expect(genesysToken("commercial", dir, seeds)).toBe("from-env");
    saveGenesysToken("commercial", "  pasted  \n", dir);
    expect(readFileSync(tokenFile("commercial", dir), "utf8")).toBe("pasted");
    expect(genesysToken("commercial", dir, seeds)).toBe("pasted");
  });

  it("keeps each org's token apart, each seeded by its own env variable", () => {
    const seeds = { GENESYS_TOKEN: "from-env", GBD_TOKEN: "Bearer gbd-from-env" };
    const dir = tmpDir();
    expect(genesysToken("gbd", dir, seeds)).toBe("gbd-from-env");
    saveGenesysToken("gbd", "gbd-token", dir);
    expect(genesysToken("gbd", dir, seeds)).toBe("gbd-token");
    expect(genesysToken("specialty", dir, seeds)).toBeUndefined();
    expect(genesysToken("ingenio", dir, { INGENIO_TOKEN: "Bearer seed-i" })).toBe("seed-i");
    expect(genesysToken("caremore", dir, { CAREMORE_TOKEN: "seed-c" })).toBe("seed-c");
    expect(genesysToken("commercial", dir, seeds)).toBe("from-env");
    expect(tokenFile("commercial", dir)).toBe(path.join(dir, "genesys-token"));
  });

  it("is undefined with neither a saved token nor GENESYS_TOKEN", () => {
    expect(genesysToken("commercial", tmpDir(), {})).toBeUndefined();
  });

  it("keeps who saved a token, whose account it is and when, beside it and without the token", () => {
    const dir = tmpDir();
    expect(tokenMeta("gbd", dir)).toEqual({ savedAt: null, savedBy: null, tokenUser: null, genesysOrg: null, lastHeardAt: null, expiredAt: null, lives: [] });
    const at = new Date("2026-12-18T10:00:00Z");
    saveGenesysToken("gbd", "secret-token", dir, { savedBy: { domainId: "AG12345", name: "Rowan Vale" }, tokenUser: "Juno Park", genesysOrg: "Anthem GBD" }, at);
    expect(tokenMeta("gbd", dir)).toEqual({ savedAt: at.toISOString(), savedBy: { domainId: "AG12345", name: "Rowan Vale" }, tokenUser: "Juno Park", genesysOrg: "Anthem GBD", lastHeardAt: null, expiredAt: null, lives: [] });
    expect(readFileSync(metaFile("gbd", dir), "utf8")).not.toContain("secret-token");
  });

  it("keeps the first refusal as the expiry and each pasted token's life, until a new token", () => {
    const dir = tmpDir();
    const saved = new Date("2026-12-17T09:00:00Z"), dead = new Date("2026-12-18T09:05:00Z");
    saveGenesysToken("gbd", "tok", dir, { savedBy: null, tokenUser: "Juno Park", genesysOrg: null }, saved);
    noteExpired("gbd", dead, dir);
    noteExpired("gbd", new Date(dead.getTime() + 5_000), dir);
    expect(tokenMeta("gbd", dir).expiredAt).toBe(dead.toISOString());
    expect(tokenMeta("gbd", dir).lives).toEqual([{ savedAt: saved.toISOString(), expiredAt: dead.toISOString(), tokenUser: "Juno Park" }]);
    saveGenesysToken("gbd", "tok2", dir, undefined, new Date("2026-12-18T10:00:00Z"));
    expect(tokenMeta("gbd", dir).expiredAt).toBeNull();
    expect(tokenMeta("gbd", dir).lives).toHaveLength(1);
  });

  it("takes a refusal back when the same token is heard again, and keeps at most MAX_LIVES", () => {
    const dir = tmpDir();
    const t = (h: number) => new Date(Date.UTC(2026, 11, 1, h));
    saveGenesysToken("specialty", "tok", dir, undefined, t(0));
    noteExpired("specialty", t(1), dir);
    noteHeard("specialty", t(2), dir);
    expect(tokenMeta("specialty", dir)).toMatchObject({ expiredAt: null, lives: [], lastHeardAt: t(2).toISOString() });
    for (let i = 0; i < MAX_LIVES + 3; i++) {
      saveGenesysToken("specialty", "tok", dir, undefined, t(10 + 2 * i));
      noteExpired("specialty", t(11 + 2 * i), dir);
    }
    const lives = tokenMeta("specialty", dir).lives;
    expect(lives).toHaveLength(MAX_LIVES);
    expect(lives[0].savedAt).toBe(t(16).toISOString());
  });

  it("a token from the server settings gets an expiry but no life (its start is unknown)", () => {
    const dir = tmpDir();
    noteExpired("commercial", new Date("2026-12-18T00:00:00Z"), dir);
    expect(tokenMeta("commercial", dir)).toMatchObject({ expiredAt: "2026-12-18T00:00:00.000Z", lives: [] });
  });

  it("writes the last-heard time at most once a minute, and a new token keeps it", () => {
    const dir = tmpDir();
    const t0 = new Date("2026-12-18T10:00:00Z");
    noteHeard("specialty", t0, dir);
    expect(tokenMeta("specialty", dir).lastHeardAt).toBe(t0.toISOString());
    noteHeard("specialty", new Date(t0.getTime() + 5_000), dir);
    expect(tokenMeta("specialty", dir).lastHeardAt).toBe(t0.toISOString()); // not written yet
    const t1 = new Date(t0.getTime() + HEARD_WRITE_MS);
    noteHeard("specialty", t1, dir);
    expect(tokenMeta("specialty", dir).lastHeardAt).toBe(t1.toISOString());
    saveGenesysToken("specialty", "tok", dir);
    expect(tokenMeta("specialty", dir).lastHeardAt).toBe(t1.toISOString());
  });
});

describe("admin secret", () => {
  it("matches only the configured secret", () => {
    expect(validAdminSecret("s3cret", "s3cret")).toBe(true);
    expect(validAdminSecret("s3cre", "s3cret")).toBe(false);
    expect(validAdminSecret("other!", "s3cret")).toBe(false);
  });

  it("refuses everything while no secret is configured", () => {
    expect(validAdminSecret("", "")).toBe(false);
    expect(validAdminSecret("anything", "")).toBe(false);
  });
});

describe("the token cache", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.resetModules(); });

  it("is one for every module instance: a token saved through one bundle is the one another reads", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rtm-cwd-"));
    try {
      vi.spyOn(process, "cwd").mockReturnValue(dir);
      vi.resetModules();
      const boot = await import("./tokenStore");
      expect(boot.genesysToken("specialty", undefined, {})).toBeUndefined();
      vi.resetModules();
      const route = await import("./tokenStore");
      expect(route).not.toBe(boot);
      route.saveGenesysToken("specialty", "pasted-later");
      expect(boot.genesysToken("specialty", undefined, {})).toBe("pasted-later");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
