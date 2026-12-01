import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { genesysToken, loadActiveOrg, saveActiveOrg, saveGenesysToken, tokenFile, validAdminSecret } from "./tokenStore";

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
    expect(genesysToken("commercial", dir, seeds)).toBe("from-env");
    expect(tokenFile("commercial", dir)).toBe(path.join(dir, "genesys-token"));
  });

  it("is undefined with neither a saved token nor GENESYS_TOKEN", () => {
    expect(genesysToken("commercial", tmpDir(), {})).toBeUndefined();
  });
});

describe("active org", () => {
  it("is Commercial until another is saved, and ignores an unknown id", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rtm-org-"));
    try {
      expect(loadActiveOrg(dir)).toBe("commercial");
      saveActiveOrg("gbd", dir);
      expect(loadActiveOrg(dir)).toBe("gbd");
      writeFileSync(path.join(dir, "genesys-org"), "elsewhere");
      expect(loadActiveOrg(dir)).toBe("commercial");
    } finally { rmSync(dir, { recursive: true, force: true }); }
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
