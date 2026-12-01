import { describe, expect, it, vi } from "vitest";
import type { OrgRole } from "@/lib/engine/identity";
import { isFloorChoice, notifySessionFloor, onSessionFloorChange, resolveFloor } from "./floor";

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
