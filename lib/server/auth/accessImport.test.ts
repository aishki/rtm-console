import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCESS_LOCKED_TEXT, APPLY_UNCERTAIN_TEXT, CHANGE_UNREACHABLE_TEXT, DEVS_ONLY_TEXT, LOG_FAILED_TEXT, NOT_ASSOCIATE_TEXT, SETTINGS_TEXT,
  INACTIVE_TEXT, ON_LEAVE_TEXT, TERMINATED_TEXT, type ImportPage, type ImportPreview, accessCopy, importRequest, previewRequest,
} from "./access";
import { HEADERS_TEXT } from "@/lib/access/csvImport";
import { fakeCgsOne } from "./cgsone.fake";
import { fakeCgsAuth } from "./cgsauth.fake";
import { fallbackAdmins } from "./fallback";
import { accessLock } from "./accessLock";
import type { Me } from "./sessions";

vi.mock("./fallback", () => ({ fallbackAdmins: vi.fn() }));
vi.mock("./accessLock", () => ({ accessLock: vi.fn() }));

const g = globalThis as unknown as { __accessCopy?: unknown; __accessQueue?: unknown };
const reset = () => { delete g.__accessCopy; delete g.__accessQueue; };
const DEV = "AG11111";
const me = (domainId = DEV): Me => ({ domainId, name: "Test Dev", role: "agent", who: null, org: null });
const people = () => fakeCgsAuth({ associates: [
  ...["AG00001", "AG11111", "AG22222", "AG33333", "AG44444", "AG55555"].map(domainId => ({ domainId, firstName: "P", lastName: domainId })),
  { domainId: "AG66666", firstName: "Lea", lastName: "Ve", status: "On Leave" },
  { domainId: "AG77777", firstName: "Ter", lastName: "Min", status: "Terminated", active: false, disabled: true },
  { domainId: "AG88888", firstName: "Dis", lastName: "Abled", status: "Active", disabled: true },
] });
const csv = (...rows: string[]) => ["domain id,role", ...rows].join("\n");
const page = (r: Awaited<ReturnType<typeof importRequest>>): ImportPage => {
  if (r.status !== 200) throw new Error(`expected 200, got ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as ImportPage;
};

beforeEach(() => {
  reset();
  vi.mocked(fallbackAdmins).mockReturnValue(new Set(["AG00001"]));
  vi.mocked(accessLock).mockReturnValue({ locked: false, managers: new Set() });
});
afterEach(() => { reset(); vi.restoreAllMocks(); });

describe("importing access from a CSV", () => {
  it("adds each person to their role, logs one row each and answers the updated lists", async () => {
    const cgs = fakeCgsOne({ devs: [DEV] });
    const r = page(await importRequest(me(), csv("ag22222,Agent", "AG33333,Team Lead", "AG44444,Agent"), { cgs, cgsAuth: people() }));
    expect(r.rows.map(x => [x.line, x.domainId, x.outcome])).toEqual([[2, "AG22222", "added"], [3, "AG33333", "added"], [4, "AG44444", "added"]]);
    expect(r.rows.map(x => x.role)).toEqual(["Agent", "Team Lead", "Agent"]);
    expect(cgs.stored.agent).toEqual(["AG22222", "AG44444"]);
    expect(cgs.stored.tl).toEqual(["AG33333"]);
    expect(cgs.log.map(l => [l.action, l.role, l.targetDomainId, l.approvedBy])).toEqual([
      ["grant", "rtmteamleads", "AG33333", DEV], ["grant", "rtmagents", "AG22222", DEV], ["grant", "rtmagents", "AG44444", DEV],
    ]);
    expect(r.page.agents.map(p => p.domainId)).toEqual(["AG22222", "AG44444"]);
    expect(r.page.canChange).toBe(true);
    expect([...accessCopy().agents]).toEqual(["AG22222", "AG44444"]);
  });

  it("never changes someone who has a role, read fresh, the fallback Admins included", async () => {
    const cgs = fakeCgsOne({ devs: [DEV], mgrs: ["AG22222"] });
    page(await importRequest(me(), csv("AG55555,Agent"), { cgs, cgsAuth: people() }));
    cgs.stored.senior.push("ag33333"); // Added elsewhere a moment ago: the cached copy does not know.
    const r = page(await importRequest(me(), csv("AG22222,Agent", "AG33333,Admin", "AG00001,Agent"), { cgs, cgsAuth: people() }));
    expect(r.rows.map(x => [x.outcome, x.reason])).toEqual([
      ["skipped", "Already has the Manager role."], ["skipped", "Already has the Senior Leader role."], ["skipped", "Already has the Admin role."],
    ]);
    expect(cgs.log).toHaveLength(1);
    expect(cgs.stored.admin).toEqual([]);
  });

  it("imports the valid rows beside invalid ones and people who are not active associates", async () => {
    const cgs = fakeCgsOne({ devs: [DEV] });
    const r = page(await importRequest(me(), csv("nobody,Agent", "AG22222,Boss", "AG99999,Agent", "AG33333,Agent"), { cgs, cgsAuth: people() }));
    expect(r.rows.map(x => x.outcome)).toEqual(["rejected", "rejected", "rejected", "added"]);
    expect(r.rows[2].reason).toBe(NOT_ASSOCIATE_TEXT);
    expect(cgs.stored.agent).toEqual(["AG33333"]);
    expect(cgs.log).toHaveLength(1);
  });

  it("refuses a file with the wrong headers", async () => {
    const cgs = fakeCgsOne({ devs: [DEV] });
    expect(await importRequest(me(), "id,role\nAG22222,Agent", { cgs, cgsAuth: people() })).toEqual({ status: 400, body: { error: HEADERS_TEXT } });
  });

  it("is for developers, and while locked for the named managers only", async () => {
    const cgs = fakeCgsOne({ devs: [DEV], admins: ["AG22222"] });
    const deps = { cgs, cgsAuth: people() };
    expect(await importRequest(me("AG22222"), csv("AG33333,Agent"), deps)).toEqual({ status: 403, body: { error: DEVS_ONLY_TEXT } });
    vi.mocked(accessLock).mockReturnValue({ locked: true, managers: new Set(["AG44444"]) });
    expect(await importRequest(me(), csv("AG33333,Agent"), deps)).toEqual({ status: 403, body: { error: ACCESS_LOCKED_TEXT } });
    expect(cgs.log).toHaveLength(0);
  });

  it("changes nothing when CGSAuth or CGS One cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ devs: [DEV] });
    const auth = people();
    page(await importRequest(me(), csv("AG55555,Agent"), { cgs, cgsAuth: auth }));
    const refused = { status: 503, body: { error: CHANGE_UNREACHABLE_TEXT } };
    auth.down = true;
    expect(await importRequest(me(), csv("AG22222,Agent"), { cgs, cgsAuth: auth })).toEqual(refused);
    expect(await importRequest(me(), csv("AG22222,Agent"), { cgs, cgsAuth: null })).toEqual(refused);
    auth.down = false; cgs.down = true;
    expect(await importRequest(me(), csv("AG22222,Agent"), { cgs, cgsAuth: auth })).toEqual(refused);
    expect(cgs.log).toHaveLength(1);
  });

  it("without CGS One nobody is a developer; a known one is told access is in server settings", async () => {
    page(await importRequest(me(), csv("AG55555,Agent"), { cgs: fakeCgsOne({ devs: [DEV] }), cgsAuth: people() }));
    expect(await importRequest(me(), csv("AG22222,Agent"), { cgs: null, cgsAuth: people() })).toEqual({ status: 503, body: { error: SETTINGS_TEXT } });
  });

  it("one role's failure does not stop the others, and each row says what happened", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ devs: [DEV] });
    const real = cgs.grantMany.bind(cgs);
    cgs.grantMany = async (role, ids, by) => {
      cgs.logFails = role === "admin"; cgs.writeFails = role === "tl";
      return real(role, ids, by);
    };
    const r = page(await importRequest(me(), csv("AG22222,Admin", "AG33333,Team Lead", "AG44444,Agent"), { cgs, cgsAuth: people() }));
    expect(r.rows.map(x => [x.outcome, x.reason])).toEqual([["failed", LOG_FAILED_TEXT], ["failed", APPLY_UNCERTAIN_TEXT], ["added", undefined]]);
    expect(r.page.agents.map(p => p.domainId)).toEqual(["AG44444"]);
    // Server logs never name anyone.
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/AG\d{5}/);
  });

  it("shows the new people even when the lists cannot be re-read afterwards", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ devs: [DEV] });
    const real = cgs.grantMany.bind(cgs);
    cgs.grantMany = async (...a) => { const out = await real(...a); cgs.down = true; return out; };
    const r = page(await importRequest(me(), csv("AG22222,Agent", "AG33333,Agent"), { cgs, cgsAuth: people() }));
    expect(r.page.agents.map(p => p.domainId)).toEqual(["AG22222", "AG33333"]);
  });

  it("two imports at once do not give one person two roles", async () => {
    const cgs = fakeCgsOne({ devs: [DEV] });
    const deps = { cgs, cgsAuth: people() };
    const [a, b] = await Promise.all([importRequest(me(), csv("AG22222,Agent"), deps), importRequest(me(), csv("AG22222,Admin"), deps)]);
    expect([page(a).rows[0].outcome, page(b).rows[0].outcome]).toEqual(["added", "skipped"]);
    expect(cgs.stored.admin).toEqual([]);
  });
});

describe("matching the file against the roster of associates", () => {
  const FILE = csv("nobody,Agent", "AG99999,Agent", "AG77777,Agent", "AG88888,Agent", "AG66666,Agent", "AG22222,Agent", "AG33333,Admin");
  const EXPECTED = [
    [null, "rejected", "Domain ID must be two letters and five digits.", undefined],
    [null, "rejected", NOT_ASSOCIATE_TEXT, undefined],
    ["Ter Min", "rejected", TERMINATED_TEXT, undefined],
    ["Dis Abled", "rejected", INACTIVE_TEXT, undefined],
    ["Lea Ve", "ready", undefined, ON_LEAVE_TEXT],
    ["P AG22222", "ready", undefined, undefined],
    ["P AG33333", "skipped", "Already has the Manager role.", undefined],
  ];
  const shape = (rows: ImportPreview["rows"] | ImportPage["rows"]) => rows.map(r => [r.name, r.outcome, r.reason, r.warning]);

  it("the preview names each match, rejects those who may not be added, warns about leave and changes nothing", async () => {
    const cgs = fakeCgsOne({ devs: [DEV], mgrs: ["AG33333"] });
    const r = await previewRequest(me(), FILE, { cgs, cgsAuth: people() });
    expect(r.status).toBe(200);
    expect(shape((r.body as ImportPreview).rows)).toEqual(EXPECTED);
    expect(cgs.log).toHaveLength(0);
    expect(cgs.stored.agent).toEqual([]);
  });

  it("the import decides the same way, whatever the preview said, and keeps the leave warning", async () => {
    const cgs = fakeCgsOne({ devs: [DEV], mgrs: ["AG33333"] });
    const r = page(await importRequest(me(), FILE, { cgs, cgsAuth: people() }));
    expect(shape(r.rows)).toEqual(EXPECTED.map(([n, o, ...rest]) => [n, o === "ready" ? "added" : o, ...rest]));
    expect(cgs.stored.agent).toEqual(["AG66666", "AG22222"]);
  });

  it("someone terminated who still holds a role is reported as terminated", async () => {
    const cgs = fakeCgsOne({ devs: [DEV], agents: ["AG77777"] });
    const r = await previewRequest(me(), csv("AG77777,Agent"), { cgs, cgsAuth: people() });
    expect((r.body as ImportPreview).rows[0]).toMatchObject({ outcome: "rejected", reason: TERMINATED_TEXT });
  });

  it("the preview has the import's gate, and no preview without the roster", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cgs = fakeCgsOne({ devs: [DEV] });
    const auth = people();
    expect(await previewRequest(me("AG22222"), FILE, { cgs, cgsAuth: auth })).toEqual({ status: 403, body: { error: DEVS_ONLY_TEXT } });
    auth.down = true;
    expect(await previewRequest(me(), FILE, { cgs, cgsAuth: auth })).toEqual({ status: 503, body: { error: CHANGE_UNREACHABLE_TEXT } });
    vi.mocked(accessLock).mockReturnValue({ locked: true, managers: new Set() });
    expect(await previewRequest(me(), FILE, { cgs, cgsAuth: auth })).toEqual({ status: 403, body: { error: ACCESS_LOCKED_TEXT } });
  });
});
