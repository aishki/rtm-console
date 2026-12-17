"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CsvImportDialog } from "@/components/chrome/CsvImportDialog";
import { QueueMapDialog } from "@/components/console/QueueMapDialog";
import { api, attempt } from "@/lib/client/api";
import { chosenMessage, floorEntries } from "@/lib/client/floorMenu";
import { usePerms } from "@/lib/client/hooks";
import { useConsole } from "@/lib/client/store";
import type { FloorChoice } from "@/lib/types";
import { C, Card, DevButton, Dot } from "./ui";

const BLURB: Partial<Record<FloorChoice, string>> = {
  sim: "Your own simulator: invented states over the real teams when a roster is available. Only you see it.",
  demo: "Your own demo floor for walkthroughs: real queues and teams, invented people. Nothing is saved.",
};

const KEYS = [
  { key: "1", text: "Show the pop-up the role you are viewing gets (any floor). Nothing is logged." },
  { key: "2 · 3", text: "Demo floor: move the cue agent to their next Overbreak strike." },
  { key: "0", text: "Demo floor: pick a fresh cue agent." },
];

/** Which floor this session watches, the demo keys, the queue mapping and import & replay. */
export function DataDemo() {
  const router = useRouter();
  const perms = usePerms();
  const floor = useConsole(s => s.floor);
  const orgs = useConsole(s => s.orgs);
  const canPrivate = useConsole(s => s.canPrivateFloors);
  const feed = useConsole(s => s.feed);
  const replay = useConsole(s => s.replay);
  const toast = useConsole(s => s.toast);
  const [mapping, setMapping] = useState(false);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState<FloorChoice | null>(null);

  const choose = async (id: FloorChoice) => {
    setBusy(id);
    const res = await attempt(api.setFloor(id));
    setBusy(null);
    if (res) toast("info", ...chosenMessage(res));
  };
  const canImport = feed !== "gencloud" && !!perms?.replay;

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[28px] font-semibold tracking-[-0.02em]">Data &amp; demo</h1>
        <p className="m-0 max-w-[720px] text-sm leading-normal text-[#8d84a6]">What this session watches. Choosing a floor changes only your own console; everyone else stays where they are.</p>
      </div>

      <Card title="Data source" sub="this session only">
        <div role="radiogroup" aria-label="Data source" className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {floorEntries(orgs, canPrivate).map(e => {
            const on = e.id === floor;
            return (
              <button
                key={e.id} type="button" role="radio" aria-checked={on} disabled={busy !== null} onClick={() => !on && void choose(e.id)}
                className={`flex flex-col gap-1 rounded-12 border px-4 py-3 text-left transition-colors duration-150 ${on ? "border-[#a98bff] bg-[#241a3d]" : "border-[#2a2045] hover:border-[#3a2d5c] hover:bg-[#1a1230]"}`}
              >
                <span className="flex items-center gap-2 text-sm font-semibold text-[#ece8f6]">
                  <Dot color={on ? C.violet : e.notConnected ? C.grey : C.green} />{e.label}
                  {e.notConnected && <span className="rounded-pill bg-[#1a1230] px-2 py-0.5 text-[11px] font-medium text-[#8d84a6]">Not connected</span>}
                  {busy === e.id && <span className="text-xs font-normal text-[#8d84a6]">switching…</span>}
                </span>
                <span className="text-[13px] leading-normal text-[#8d84a6]">{BLURB[e.id] ?? (e.role ? `Live Genesys feed · you are ${e.role} here` : "Live Genesys feed")}</span>
              </button>
            );
          })}
        </div>
        {replay && (
          <div className="flex flex-wrap items-center gap-3 text-[13px] text-[#d6d0e6]">
            <Dot color={C.amber} />A replay is running in this session.
            <DevButton onClick={async () => { if (await attempt(api.exitReplay().then(() => true))) toast("info", "Back to the live feed", "Replay results were cleared."); }}>Exit replay</DevButton>
          </div>
        )}
      </Card>

      <div className="flex flex-wrap items-stretch gap-3.5">
        <Card title="Demo keys" sub="press on any console page" className="flex-[1_1_340px]">
          <div className="flex flex-col gap-2">
            {KEYS.map(k => (
              <div key={k.key} className="flex items-baseline gap-3 text-[13px]">
                <kbd className="min-w-[52px] rounded-8 border border-[#3a2d5c] bg-[#1a1230] px-2 py-0.5 text-center font-mono text-xs text-[#ece8f6]">{k.key}</kbd>
                <span className="leading-normal text-[#d6d0e6]">{k.text}</span>
              </div>
            ))}
          </div>
        </Card>
        <Card title="Queue mapping" sub="which queues belong to which Tower, Sub-Tower and LOB" className="flex-[1_1_340px]">
          <p className="m-0 text-[13px] leading-normal text-[#8d84a6]">Upload the WFM workbook to replace the mapping. Every console regroups at once, without a reload.</p>
          <div className="flex flex-wrap items-center gap-3">
            <DevButton tone="primary" disabled={!perms?.mapping} onClick={() => setMapping(true)}>Upload mapping</DevButton>
            {!perms?.mapping && <span className="text-xs text-[#8d84a6]">View as Admin to upload.</span>}
          </div>
        </Card>
        <Card title="Import & replay" sub="run a past day through the rules" className="flex-[1_1_340px]">
          <p className="m-0 text-[13px] leading-normal text-[#8d84a6]">Import a Genesys CSV export or the Excel template and replay it at 60×. Results land in Dashboards and the Instance Ledger.</p>
          <div className="flex flex-wrap items-center gap-3">
            <DevButton tone="primary" disabled={!canImport} onClick={() => setImporting(true)}>Import floor data</DevButton>
            {!canImport && <span className="text-xs text-[#8d84a6]">{feed === "gencloud" ? "Switch to the simulator or demo floor first." : "View as Admin or Manager to import."}</span>}
          </div>
        </Card>
      </div>

      {mapping && <QueueMapDialog onClose={() => setMapping(false)} />}
      {importing && (
        <CsvImportDialog
          onClose={() => setImporting(false)}
          onStarted={() => {
            setImporting(false);
            toast("info", "Replay started at 60×", "The rules engine is processing the imported day. Results land in Dashboards and the Instance Ledger.");
            router.push("/console");
          }}
        />
      )}
    </>
  );
}
