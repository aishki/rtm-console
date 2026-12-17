import { describe, expect, it } from "vitest";
import { HEADERS_TEXT, MAX_IMPORT_ROWS, isCsvName, parseAccessCsv, planImport } from "./csvImport";

const parsed = (text: string) => {
  const r = parseAccessCsv(text);
  if (!r.ok) throw new Error(r.error);
  return r.rows;
};
const nobody = () => null;

describe("reading an access CSV", () => {
  it("reads every role, whatever the capitals and spaces, and upper-cases the Domain ID", () => {
    const rows = parsed("Domain ID,Role\nag11111,Agent\nAG22222, team  lead \nAG33333,MANAGER\nAG44444,Senior Leader\nAG55555,admin\n");
    expect(planImport(rows, nobody)).toEqual([
      { line: 2, domainId: "AG11111", role: "agent", outcome: "ready" },
      { line: 3, domainId: "AG22222", role: "tl", outcome: "ready" },
      { line: 4, domainId: "AG33333", role: "mgr", outcome: "ready" },
      { line: 5, domainId: "AG44444", role: "senior", outcome: "ready" },
      { line: 6, domainId: "AG55555", role: "admin", outcome: "ready" },
    ]);
  });

  it("takes the columns in either order, a byte-order mark, Windows line ends and empty trailing columns", () => {
    expect(planImport(parsed("\uFEFFrole,domain id,,\r\nAgent,AG11111,,\r\n"), nobody)).toEqual([{ line: 2, domainId: "AG11111", role: "agent", outcome: "ready" }]);
  });

  it.each(["AG11111,Agent\n", "domain id\nAG11111\n", "domain id,role,name\nAG11111,Agent,Ada\n", "domain id;role\nAG11111;Agent\n", "domain id,domain id\n", "role,name\n", ""])("refuses other headers: %j", text => {
    expect(parseAccessCsv(text)).toEqual({ ok: false, error: HEADERS_TEXT });
  });

  it("refuses a file with no people, or too many", () => {
    expect(parseAccessCsv("domain id,role\n\n").ok).toBe(false);
    const people = (n: number) => `domain id,role\n${Array.from({ length: n }, (_, i) => `AG${String(i).padStart(5, "0")},Agent`).join("\n")}`;
    expect(parseAccessCsv(people(MAX_IMPORT_ROWS)).ok).toBe(true);
    expect(parseAccessCsv(people(MAX_IMPORT_ROWS + 1)).ok).toBe(false);
  });

  it("numbers rows as the file does, past blank lines and quoted line breaks", () => {
    const rows = parsed('domain id,role\n\nAG11111,Agent\n,,\n"AG2\n2222",Agent\nAG33333,Agent\n');
    expect(rows.map(r => r.line)).toEqual([3, 5, 7]);
  });

  it("accepts .csv names only", () => {
    expect(isCsvName("People.CSV")).toBe(true);
    expect(isCsvName("people.xlsx")).toBe(false);
    expect(isCsvName("people.csv.xlsx")).toBe(false);
  });
});

describe("deciding each row", () => {
  it.each(["A123456", "AG1234", "AG123456", "12345AG", "", "AG 12345"])("rejects the Domain ID %j", id => {
    expect(planImport(parsed(`domain id,role\n${id},Agent\n`), nobody)[0]).toMatchObject({ line: 2, outcome: "rejected", reason: expect.stringContaining("Domain ID") });
  });

  it.each(["Supervisor", "", "constructor", "tl", "Agents"])("rejects the role %j", role => {
    expect(planImport(parsed(`domain id,role\nAG11111,${role}\n`), nobody)[0]).toMatchObject({ outcome: "rejected", reason: expect.stringContaining("Role") });
  });

  it("rejects a row with more than two values", () => {
    expect(planImport(parsed("domain id,role\nAG11111,Agent,Admin\n"), nobody)[0].outcome).toBe("rejected");
  });

  it("skips someone who already has a role, the same or another", () => {
    const plan = planImport(parsed("domain id,role\nAG11111,Agent\nAG22222,Admin\n"), id => (id === "AG11111" ? "mgr" : "admin"));
    expect(plan.map(r => [r.outcome, r.reason])).toEqual([["skipped", "Already has the Manager role."], ["skipped", "Already has the Admin role."]]);
  });

  it("a repeat of the same role is skipped after the first", () => {
    expect(planImport(parsed("domain id,role\nAG11111,Agent\nag11111,agent\n"), nobody).map(r => [r.outcome, r.reason])).toEqual([["ready", undefined], ["skipped", "Repeats line 2."]]);
  });

  it("one person with different roles is rejected on every row, whoever they are", () => {
    const plan = planImport(parsed("domain id,role\nAG11111,Agent\nAG11111,Admin\nAG11111,Agent\nAG22222,Agent\n"), nobody);
    expect(plan.map(r => r.outcome)).toEqual(["rejected", "rejected", "rejected", "ready"]);
  });
});
