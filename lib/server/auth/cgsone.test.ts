import { describe, expect, it } from "vitest";
import { AccessLogError, GROUP, normaliseMembers } from "./cgsone";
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
    expect(GROUP).toEqual({ admin: "rtmadmins", senior: "rtmseniors" });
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
    expect(await one.members()).toEqual({ admins: ["AG11111"], seniors: [] });
  });

  it("history is RTM's rows only, newest first, within the limit", async () => {
    const t = (n: number) => new Date(2026, 0, 1, 0, n);
    const row = { action: "grant" as const, role: "admin" as const, approvedBy: "AG99999" };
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
});
