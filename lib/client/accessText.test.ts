import { describe, expect, it } from "vitest";
import { TABS } from "@/lib/ui/palette";
import { PERMS } from "@/lib/engine/scope";
import { canRemove, heldRoles, historyLine, nameOrId, whenText } from "./accessText";

const row = { action: "grant" as const, role: "senior" as const, targetDomainId: "AG34567", targetName: "Cy Lim", approvedBy: "AG23456", approvedByName: "Ben Cruz", approvedAt: "2026-12-02T14:05:00Z" };

describe("access text", () => {
  it("words grants and removals, falling back to Domain IDs", () => {
    expect(historyLine(row)).toBe("Ben Cruz granted Senior Leader to Cy Lim");
    expect(historyLine({ ...row, action: "revoke", role: "admin", targetName: null, approvedByName: null })).toBe("AG23456 removed Admin from AG34567");
  });
  it("formats the time", () => {
    expect(whenText(row.approvedAt, "UTC")).toBe("2 Dec 2026 14:05");
    expect(whenText("nonsense")).toBe("nonsense");
  });
  it("knows the role each person holds, the highest when they are on several lists", () => {
    const p = (domainId: string) => ({ domainId, name: null, source: "cgsone" as const });
    const held = heldRoles({ admins: [p("AG1")], seniors: [], mgrs: [p("AG1"), p("AG2")], tls: [], agents: [p("AG2"), p("AG3")] });
    expect([...held]).toEqual([["AG1", "admin"], ["AG2", "mgr"], ["AG3", "agent"]]);
  });
  it("names fall back to the id", () => {
    expect(nameOrId(null, "AG1")).toBe("AG1");
    expect(nameOrId(" ", "AG1")).toBe("AG1");
  });
  it("only cgsone people are removable, and not when managed in settings", () => {
    expect(canRemove({ domainId: "A", name: null, source: "cgsone" }, "cgsone")).toBe(true);
    expect(canRemove({ domainId: "A", name: null, source: "settings" }, "cgsone")).toBe(false);
    expect(canRemove({ domainId: "A", name: null, source: "cgsone" }, "settings")).toBe(false);
  });
});

describe("Access tab permissions", () => {
  it("belongs to no role (developers get it whatever their role), and every role's first tab is unchanged", () => {
    expect(TABS.some(t => t.id === "access" && t.href === "/access")).toBe(true);
    for (const p of Object.values(PERMS)) expect(p.tabs.includes("access")).toBe(false);
    expect(PERMS.admin.tabs[0]).toBe("console");
    expect(PERMS.senior.tabs[0]).toBe("dash");
    expect(PERMS.agent.tabs[0]).toBe("myview");
  });
});
