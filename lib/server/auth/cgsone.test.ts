import { describe, expect, it } from "vitest";
import { AccessApplyError, AccessLogError, DEV_GROUP, GROUP, normaliseMembers, type AccessRole } from "./cgsone";
import { fakeCgsOne } from "./cgsone.fake";

describe("CGSONE access", () => {
  it("normalises members on read; pull removes every spelling", async () => {
    expect(normaliseMembers([" ag12345", "AG12345", 7])).toEqual(["AG12345"]);
    const one = fakeCgsOne({ admins: [" ag12345", "AG12345", 7, "AG54321"] });
    expect((await one.members()).admins).toEqual(["AG12345", "AG54321"]);
    expect(await one.revoke("admin", "AG12345", "AG99999")).toBe("revoked");
    expect(one.stored.admin).toEqual([7, "AG54321"]);
    expect((await one.members()).admins).toEqual(["AG54321"]);
  });

  it("maps roles to their groups", () => {
    expect(GROUP).toEqual({ admin: "rtmadmins", senior: "rtmseniors", mgr: "rtmmanagers", tl: "rtmteamleads", agent: "rtmagents" });
    expect(DEV_GROUP).toBe("rtmdevs");
  });

  it("reads the developers group, normalised, alongside the access groups", async () => {
    const one = fakeCgsOne({ admins: ["AG11111"], devs: [" ag33333", "AG33333", "junk"] });
    expect(await one.members()).toEqual({ admins: ["AG11111"], seniors: [], mgrs: [], tls: [], agents: [], devs: ["AG33333"] });
  });

  it("grants once, then says already; revoking a non-member says absent and logs nothing", async () => {
    const one = fakeCgsOne();
    expect(await one.grant("senior", "ag12345", "AG99999")).toBe("granted");
    expect(await one.grant("senior", "AG12345", "AG99999")).toBe("already");
    expect((await one.members()).seniors).toEqual(["AG12345"]);
    expect(await one.revoke("admin", "AG12345", "AG99999")).toBe("absent");
    expect(one.log).toHaveLength(1);
  });

  it("a failed log write refuses the change and leaves members unchanged", async () => {
    const one = fakeCgsOne({ admins: ["AG11111"] });
    one.logFails = true;
    await expect(one.grant("admin", "AG12345", "AG99999")).rejects.toBeInstanceOf(AccessLogError);
    await expect(one.revoke("admin", "AG11111", "AG99999")).rejects.toBeInstanceOf(AccessLogError);
    expect(await one.members()).toEqual({ admins: ["AG11111"], seniors: [], mgrs: [], tls: [], agents: [], devs: [] });
  });

  it("history is RTM's rows only, newest first, within the limit", async () => {
    const t = (n: number) => new Date(2026, 0, 1, 0, n);
    const row = { action: "grant" as const, role: "rtmadmins", approvedBy: "AG99999" };
    const one = fakeCgsOne({
      log: [
        { ...row, targetDomainId: "AG00001", approvedAt: t(1) },
        { ...row, targetDomainId: "AG00002", approvedAt: t(3), app: "CIAP" },
        { ...row, targetDomainId: "AG00003", approvedAt: t(2) },
      ],
    });
    expect((await one.history(10)).map(r => r.targetDomainId)).toEqual(["AG00003", "AG00001"]);
    expect(await one.history(1)).toHaveLength(1);
    await one.grant("senior", "AG12345", "AG99999");
    const [latest] = await one.history(1);
    expect(latest).toMatchObject({ action: "grant", role: "senior", targetDomainId: "AG12345", approvedBy: "AG99999" });
  });

  it("down fails every call", async () => {
    const one = fakeCgsOne();
    one.down = true;
    await expect(one.members()).rejects.toThrow();
    await expect(one.history(5)).rejects.toThrow();
  });

  it("logs the group name, as cgsone does, and history maps it back to the role", async () => {
    const one = fakeCgsOne({
      log: [{ action: "grant", role: "ciapadmins", targetDomainId: "AG00009", approvedBy: "AG99999", approvedAt: new Date(2026, 0, 1) }],
    });
    await one.grant("admin", "AG12345", "ag99999");
    await one.grant("senior", "AG12346", "AG99999");
    expect(one.log.slice(1).map(r => r.role)).toEqual(["rtmadmins", "rtmseniors"]);
    expect(one.log[1].approvedBy).toBe("AG99999");
    const rows = await one.history(10);
    expect(rows.map(r => [r.targetDomainId, r.role])).toEqual([["AG12346", "senior"], ["AG12345", "admin"]]);
  });

  it("refuses an unknown role, an invalid approver and a non-finite history limit", async () => {
    const one = fakeCgsOne();
    await expect(one.grant("boss" as AccessRole, "AG12345", "AG99999")).rejects.toThrow();
    await expect(one.grant("toString" as AccessRole, "AG12345", "AG99999")).rejects.toThrow();
    await expect(one.grant("admin", "AG12345", "nobody")).rejects.toThrow();
    await expect(one.revoke("admin", "AG12345", "")).rejects.toThrow();
    await expect(one.history(Number.NaN)).rejects.toThrow();
    await expect(one.history(Number.POSITIVE_INFINITY)).rejects.toThrow();
    expect(one.log).toHaveLength(0);
  });

  it("a membership write that fails after its log row throws AccessApplyError and changes nothing", async () => {
    const one = fakeCgsOne({ admins: ["AG11111"] });
    one.writeFails = true;
    await expect(one.grant("admin", "AG12345", "AG99999")).rejects.toBeInstanceOf(AccessApplyError);
    await expect(one.revoke("admin", "AG11111", "AG99999")).rejects.toBeInstanceOf(AccessApplyError);
    expect(one.log).toHaveLength(2);
    expect(await one.members()).toEqual({ admins: ["AG11111"], seniors: [], mgrs: [], tls: [], agents: [], devs: [] });
  });

  it("grants many at once: one log row each, members and repeats left out, and says whom it added", async () => {
    const one = fakeCgsOne({ agents: [" ag11111"] });
    expect(await one.grantMany("agent", ["AG11111", "ag22222", "AG22222", "AG33333"], "AG99999")).toEqual(["AG22222", "AG33333"]);
    expect(one.log.map(r => r.targetDomainId)).toEqual(["AG22222", "AG33333"]);
    expect((await one.members()).agents).toEqual(["AG11111", "AG22222", "AG33333"]);
    expect(await one.grantMany("agent", ["AG11111"], "AG99999")).toEqual([]);
    await expect(one.grantMany("agent", ["AG44444", "junk"], "AG99999")).rejects.toThrow();
    one.logFails = true;
    await expect(one.grantMany("agent", ["AG44444"], "AG99999")).rejects.toBeInstanceOf(AccessLogError);
    one.logFails = false; one.writeFails = true;
    await expect(one.grantMany("agent", ["AG44444"], "AG99999")).rejects.toBeInstanceOf(AccessApplyError);
    expect((await one.members()).agents).not.toContain("AG44444");
  });
});
