"use client";

import { useEffect, useRef, useState } from "react";
import type { AccessPage, ImportRow, PreviewRow } from "@/lib/server/auth/access";
import { CSV_ONLY_TEXT, IMPORT_SAMPLE, MAX_IMPORT_BYTES, TOO_LARGE_TEXT, isCsvName } from "@/lib/access/csvImport";
import { api, downloadText } from "@/lib/client/api";
import { PurpleButton, TertiaryButton } from "@/components/ui/buttons";

type Shown = PreviewRow | ImportRow;

const OUTCOME: Record<Shown["outcome"], { label: string; tone: string }> = {
  ready: { label: "Will be added", tone: "text-turquoise-text" },
  added: { label: "Added", tone: "text-turquoise-text" },
  skipped: { label: "Skipped", tone: "text-muted" },
  rejected: { label: "Rejected", tone: "text-error-text" },
  failed: { label: "Not added", tone: "text-error-text" },
};
const ORDER: Shown["outcome"][] = ["failed", "rejected", "skipped", "ready", "added"];
const messageOf = (e: unknown) => (e instanceof Error ? e.message : "That did not go through. Try again.");
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** Add many people to the access lists from a CSV file: choose it, see the server's check of every row, then import the valid ones. */
export function AccessImportDialog({ onPage, onClose }: { onPage: (p: AccessPage) => void; onClose: () => void }) {
  const [file, setFile] = useState<{ file: File; rows: PreviewRow[] } | null>(null);
  const [result, setResult] = useState<ImportRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState<"checking" | "importing" | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const pick = async (f: File | undefined) => {
    if (!f || busy) return;
    setFile(null); setError(null);
    if (!isCsvName(f.name)) { setError(CSV_ONLY_TEXT); return; }
    if (f.size > MAX_IMPORT_BYTES) { setError(TOO_LARGE_TEXT); return; }
    setBusy("checking");
    try { setFile({ file: f, rows: (await api.previewAccess(f)).rows }); }
    catch (e) { setError(messageOf(e)); }
    finally { setBusy(null); }
  };

  const start = async () => {
    if (!file || busy) return;
    setBusy("importing"); setError(null);
    try {
      const r = await api.importAccess(file.file);
      setResult(r.rows); onPage(r.page);
    } catch (e) {
      setError(messageOf(e));
      // It may have gone through even so (a lost connection, say): show what is true now, keeping the error.
      try { onPage(await api.access()); } catch { /* keep the lists as they were */ }
    } finally { setBusy(null); }
  };

  const rows: Shown[] = result ?? file?.rows ?? [];
  const count = (o: Shown["outcome"]) => rows.filter(r => r.outcome === o).length;
  const ready = count("ready");
  const warned = rows.filter(r => r.warning).length;
  const summary = [...ORDER.filter(o => count(o) > 0).reverse().map(o => `${OUTCOME[o].label}: ${count(o)}`), ...(warned ? [`On leave: ${warned}`] : [])].join(" · ");
  // What needs attention first: problems, then people on leave, then the rest.
  const sorted = ORDER.flatMap(o => rows.filter(r => r.outcome === o).sort((a, b) => Number(!!b.warning) - Number(!!a.warning)));

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center overflow-auto bg-[rgba(35,30,51,0.5)] px-4 py-12">
      <div role="dialog" aria-modal="true" aria-label="Import people from CSV" className="box-border flex w-[min(760px,100%)] flex-col gap-[18px] rounded-20 bg-white p-7">
        <div className="flex flex-col gap-2">
          <h2 className="m-0 text-2xl font-medium leading-normal tracking-[-0.02em] text-purple">{result ? "Import finished" : "Import people from CSV"}</h2>
          {!result && (
            <p className="m-0 text-pretty text-sm leading-[1.55] text-strong">
              The file needs exactly two headers, <b>domain id</b> and <b>role</b>. Roles are Agent, Team Lead, Manager, Senior Leader or Admin. Every Domain ID must match an associate who is not terminated or disabled. Anyone who already has a role is skipped, and their role stays the same.
            </p>
          )}
        </div>

        {!result && (
          <>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => fileRef.current?.click()}
              onDragOver={e => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={e => { e.preventDefault(); setDrag(false); void pick(e.dataTransfer.files[0]); }}
              className={`flex flex-col gap-1.5 rounded-15 border-2 border-dashed p-7 text-center transition-colors duration-200 ease-standard ${drag ? "border-purple bg-tint" : "border-primary-500 bg-white"}`}
            >
              <span className="text-[15px] text-ink">Drop the file here, or <b className="text-purple">browse</b></span>
              <span className="break-words text-xs text-muted">{busy === "checking" ? "Checking the file against the roster…" : file ? `${file.file.name} is loaded. Drop another file to replace it.` : "CSV files only (.csv)"}</span>
            </button>
            <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={e => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
          </>
        )}

        {rows.length > 0 && (
          <div className="flex flex-col gap-2">
            <span role="status" className="text-sm font-semibold text-strong">{summary}</span>
            <div className="max-h-[320px] overflow-auto rounded-15 border border-[var(--border-card)]">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="sticky top-0 bg-tint text-purple-900">
                  <tr>{["Line", "Domain ID", "Name", "Role", "Result"].map(h => <th key={h} scope="col" className="px-3 py-2 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {sorted.map(r => (
                    <tr key={r.line} className="border-t border-[var(--border-card)] align-top">
                      <td className="px-3 py-2 text-muted">{r.line}</td>
                      <td className="break-all px-3 py-2 text-ink">{r.domainId || "(empty)"}</td>
                      <td className={`break-words px-3 py-2 ${r.name ? "text-ink" : "text-muted"}`}>{r.name ?? "No match"}</td>
                      <td className="break-words px-3 py-2 text-ink">{r.role || "(empty)"}</td>
                      <td className="px-3 py-2"><span className={`font-semibold ${OUTCOME[r.outcome].tone}`}>{OUTCOME[r.outcome].label}</span>{r.reason && <span className="text-strong">. {r.reason}</span>}{r.warning && <span className="block font-semibold text-warning-text">Warning: {r.warning}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {error && <p role="alert" className="m-0 text-[13px] font-semibold leading-normal text-error-text">{error}</p>}

        <div className="flex flex-wrap items-center gap-2.5">
          {!result && <TertiaryButton onClick={() => downloadText(IMPORT_SAMPLE, "access_import_sample.csv")}>Download sample CSV</TertiaryButton>}
          <div className="flex-1" />
          {result ? <PurpleButton onClick={onClose}>Done</PurpleButton> : (
            <>
              <PurpleButton variant="outline" disabled={!!busy} onClick={onClose}>Cancel</PurpleButton>
              <PurpleButton disabled={!!busy || ready === 0} onClick={() => void start()}>{busy === "importing" ? "Importing…" : ready ? `Import ${people(ready)}` : "Import"}</PurpleButton>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
