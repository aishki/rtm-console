import type { AccessRole } from "@/lib/server/auth/cgsone";
import { ROLE_LABEL } from "@/lib/client/accessText";
import { parseCSVLines } from "@/lib/csv/parse";

// The Access screen's CSV import: reading the file and deciding each row by the file's own rules and who holds a role already.
// Pure. The server runs it for the preview and again for the import, and adds the roster check (lib/server/auth/access.ts).

export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 256 * 1024;
export const CSV_ONLY_TEXT = "Choose a .csv file.";
export const TOO_LARGE_TEXT = "The file is larger than 256 KB.";
export const HEADERS_TEXT = "The file must have exactly two headers: domain id and role.";
const NO_ROWS_TEXT = "The file has no people in it.";
const TOO_MANY_TEXT = `The file has more than ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Split it into smaller files.`;
const INVALID_ID_TEXT = "Domain ID must be two letters and five digits.";
const INVALID_ROLE_TEXT = "Role must be Agent, Team Lead, Manager, Senior Leader or Admin.";
const EXTRA_TEXT = "More than two values on this row.";
const CONFLICT_TEXT = "Listed with different roles in this file.";

export const IMPORT_SAMPLE = "domain id,role\nAG12345,Agent\nAG12346,Team Lead\nAG12347,Manager\nAG12348,Senior Leader\nAG12349,Admin\n";

const DOMAIN_ID = /^[A-Za-z]{2}\d{5}$/;
const tidy = (s: string | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const ROLES = new Map((Object.keys(ROLE_LABEL) as AccessRole[]).map(r => [ROLE_LABEL[r].toLowerCase(), r]));

/** A row as typed in the file. `line` is its line there, as a spreadsheet or editor numbers it. */
export interface FileRow { line: number; domainId: string; role: string; extra: boolean }

/** What is to become of a row. `domainId` is upper-cased and `role` known only when they are valid. */
export type PlanRow =
  | { line: number; domainId: string; role: AccessRole; outcome: "ready"; reason?: undefined }
  | { line: number; domainId: string; role: string; outcome: "skipped" | "rejected"; reason: string };

export const isCsvName = (name: string): boolean => /\.csv$/i.test(name);

/** The file's rows, or why the whole file is refused. */
export function parseAccessCsv(text: string): { ok: true; rows: FileRow[] } | { ok: false; error: string } {
  const [head, ...body] = parseCSVLines(text.replace(/^\uFEFF/, ""));
  const headers = (head?.cells ?? []).map(tidy);
  // A spreadsheet can save empty columns after the last one used.
  while (headers.at(-1) === "") headers.pop();
  const id = headers.indexOf("domain id"), role = headers.indexOf("role");
  if (headers.length !== 2 || id < 0 || role < 0) return { ok: false, error: HEADERS_TEXT };
  const rows = body
    .filter(r => r.cells.some(c => c.trim() !== ""))
    .map(({ line, cells }) => ({
      line,
      domainId: (cells[id] ?? "").trim(),
      role: (cells[role] ?? "").trim(),
      extra: cells.slice(2).some(c => c.trim() !== ""),
    }));
  if (rows.length === 0) return { ok: false, error: NO_ROWS_TEXT };
  if (rows.length > MAX_IMPORT_ROWS) return { ok: false, error: TOO_MANY_TEXT };
  return { ok: true, rows };
}

/** Decides each row, in file order. `roleOf` is the role a Domain ID already holds: an import never changes it. */
export function planImport(rows: FileRow[], roleOf: (domainId: string) => AccessRole | null): PlanRow[] {
  const read = rows.map(r => {
    const role = ROLES.get(tidy(r.role));
    const error = r.extra ? EXTRA_TEXT : !DOMAIN_ID.test(r.domainId) ? INVALID_ID_TEXT : !role ? INVALID_ROLE_TEXT : null;
    return { row: r, id: r.domainId.toUpperCase(), role, error };
  });
  const asked = new Map<string, Set<AccessRole>>();
  for (const { id, role, error } of read) if (!error && role) asked.set(id, (asked.get(id) ?? new Set()).add(role));

  const first = new Map<string, number>();
  return read.map(({ row, id, role, error }): PlanRow => {
    const { line } = row;
    if (error || !role) return { line, domainId: row.domainId, role: row.role, outcome: "rejected", reason: error ?? INVALID_ROLE_TEXT };
    const not = (outcome: "skipped" | "rejected", reason: string): PlanRow => ({ line, domainId: id, role: ROLE_LABEL[role], outcome, reason });
    if (asked.get(id)!.size > 1) return not("rejected", CONFLICT_TEXT);
    const held = roleOf(id);
    if (held) return not("skipped", `Already has the ${ROLE_LABEL[held]} role.`);
    const earlier = first.get(id);
    if (earlier !== undefined) return not("skipped", `Repeats line ${earlier}.`);
    first.set(id, line);
    return { line, domainId: id, role, outcome: "ready" };
  });
}
