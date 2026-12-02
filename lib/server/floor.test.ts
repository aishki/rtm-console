import { describe, expect, it, vi } from "vitest";
import type { OrgRole } from "@/lib/engine/identity";
import { chooseFloor, isFloorChoice, notifySessionFloor, onSessionFloorChange, resolveFloor } from "./floor";

const twoOrgs: OrgRole[] = [
  { org: "gbd", role: "tl", who: "u-tl" },
  { org: "specialty", role: "agent", who: "u-ag" },
];
const listed: OrgRole[] = [
  { org: "commercial", role: "admin", who: null },
  { org: "gbd", role: "admin", who: null },
  { org: "specialty", role: "admin", who: null },
];
const none = () => false;
const all = () => true;

describe("resolveFloor", () => {
  it("keeps a chosen org the person is on", () => {
    expect(resolveFloor("specialty", twoOrgs, "tl", none)).toEqual({ floor: "specialty", reset: false });
  });
  it("falls back to the default org for an org they are not on, and keeps the stored choice", () => {
    expect(resolveFloor("commercial", twoOrgs, "tl", none)).toEqual({ floor: "gbd", reset: false });
  });
  it("follows the default org when nothing is stored; listed people open on commercial", () => {
    expect(resolveFloor(null, twoOrgs, "tl", none)).toEqual({ floor: "gbd", reset: false });
    expect(resolveFloor(null, listed, "admin", none)).toEqual({ floor: "commercial", reset: false });
  });
  it("lets a listed person pick any org", () => {
    expect(resolveFloor("specialty", listed, "admin", none)).toEqual({ floor: "specialty", reset: false });
  });
  it("keeps sim or demo for an Admin whose private floor runs", () => {
    expect(resolveFloor("sim", listed, "admin", all)).toEqual({ floor: "sim", reset: false });
    expect(resolveFloor("demo", listed, "admin", k => k === "demo")).toEqual({ floor: "demo", reset: false });
  });
  it("resets sim or demo when the private floor is gone", () => {
    expect(resolveFloor("sim", listed, "admin", none)).toEqual({ floor: "commercial", reset: true });
    expect(resolveFloor("demo", listed, "admin", k => k === "sim")).toEqual({ floor: "commercial", reset: true });
  });
  it("never gives sim or demo to anyone but an Admin", () => {
    const seniors = listed.map(r => ({ ...r, role: "senior" as const }));
    expect(resolveFloor("sim", seniors, "senior", all)).toEqual({ floor: "commercial", reset: true });
    expect(resolveFloor("demo", twoOrgs, "tl", all)).toEqual({ floor: "gbd", reset: true });
  });
});

describe("isFloorChoice", () => {
  it("accepts an org, sim and demo only", () => {
    for (const x of ["commercial", "gbd", "specialty", "sim", "demo"]) expect(isFloorChoice(x)).toBe(true);
    for (const x of [null, undefined, "", "gencloud", "Commercial", 3]) expect(isFloorChoice(x)).toBe(false);
  });
});

describe("onSessionFloorChange / notifySessionFloor", () => {
  it("tells only that session's watchers, until they unsubscribe", () => {
    const a = vi.fn(), b = vi.fn();
    const offA = onSessionFloorChange("sid-a", a);
    const offB = onSessionFloorChange("sid-b", b);
    notifySessionFloor("sid-a");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    offA();
    notifySessionFloor("sid-a");
    expect(a).toHaveBeenCalledTimes(1);
    offB();
    notifySessionFloor("sid-b");
    expect(b).not.toHaveBeenCalled();
    notifySessionFloor("sid-none");
  });
});

describe("chooseFloor", () => {
  const person = (orgs: OrgRole[], role = orgs[0].role) => ({ me: { role }, orgs });
  const NOT_YOURS = { ok: false, status: 403, error: "Not one of your floors." };
  const NOT_ALLOWED = { ok: false, status: 403, error: "Your role does not allow this action." };

  it("allows an org the person is on, and refuses one they are not on", () => {
    expect(chooseFloor(person(twoOrgs), "specialty")).toEqual({ ok: true, floor: "specialty" });
    expect(chooseFloor(person(twoOrgs), "gbd")).toEqual({ ok: true, floor: "gbd" });
    expect(chooseFloor(person(twoOrgs), "commercial")).toEqual(NOT_YOURS);
  });

  it("allows Admins and Senior Leaders any org", () => {
    const seniors = listed.map(r => ({ ...r, role: "senior" as const }));
    for (const org of ["commercial", "gbd", "specialty"]) {
      expect(chooseFloor(person(listed), org)).toEqual({ ok: true, floor: org });
      expect(chooseFloor(person(seniors), org)).toEqual({ ok: true, floor: org });
    }
  });

  it("allows the simulator and the demo floor to a real Admin only", () => {
    expect(chooseFloor(person(listed), "sim")).toEqual({ ok: true, floor: "sim" });
    expect(chooseFloor(person(listed), "demo")).toEqual({ ok: true, floor: "demo" });
    const seniors = listed.map(r => ({ ...r, role: "senior" as const }));
    expect(chooseFloor(person(seniors), "sim")).toEqual(NOT_ALLOWED);
    expect(chooseFloor(person(twoOrgs), "demo")).toEqual(NOT_ALLOWED);
    // A manager on one org is not an Admin anywhere.
    expect(chooseFloor(person([{ org: "gbd", role: "mgr", who: "u-m" }]), "sim")).toEqual(NOT_ALLOWED);
  });

  it("refuses anything that is not a floor", () => {
    for (const x of [undefined, null, "", "gencloud", "Commercial", 3]) expect(chooseFloor(person(listed), x)).toEqual({ ok: false, status: 400, error: "Unknown floor." });
  });
});
