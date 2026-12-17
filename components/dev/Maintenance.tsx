"use client";

import { useState } from "react";
import { api } from "@/lib/client/api";
import { useDevStatus } from "@/lib/client/devStatus";
import { useOpenCounts } from "@/lib/client/hooks";
import { floorLabel } from "@/lib/client/floorMenu";
import { useConsole } from "@/lib/client/store";
import { C, Card, DevButton, NotYet, fieldClass, fmtNum } from "./ui";

/** The word to type before Acknowledge all runs. */
const CONFIRM_WORD = "acknowledge";

/** Acknowledge every open call-out on the floor this session views. Typed confirmation: it cannot be undone. */
function AckAll() {
  const { refresh } = useDevStatus();
  const { openInstances } = useOpenCounts();
  const floor = useConsole(s => s.floor);
  const toast = useConsole(s => s.toast);
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const where = floor ? floorLabel(floor) : "this floor";

  const run = async () => {
    setBusy(true); setError(null);
    try {
      const { count } = await api.ackAll();
      toast("info", "Acknowledged", `${fmtNum(count)} call-out${count === 1 ? " was" : "s were"} acknowledged on ${where}.`);
      setAsking(false); setTyped("");
      void refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not go through. Try again.");
    } finally { setBusy(false); }
  };

  return (
    <Card title="Acknowledge all" sub={`${where} · in the span you are viewing`} right={<span className="text-xs" style={{ color: C.red }}>cannot undo</span>} className="flex-[1_1_420px]">
      <div className="flex items-baseline gap-3">
        <span className="num font-mono text-[32px] font-medium">{fmtNum(openInstances)}</span>
        <span className="text-sm text-[#8d84a6]">open call-outs</span>
      </div>
      <p className="m-0 text-[13px] leading-normal text-[#8d84a6]">
        Marks every open call-out as acknowledged, with an audit entry naming you. For clearing a backlog after an outage, not for daily use: leaders lose the record of what they never looked at.
      </p>
      {!asking
        ? <div><DevButton tone="danger" disabled={openInstances === 0} onClick={() => setAsking(true)}>Acknowledge all…</DevButton></div>
        : (
          <div className="flex flex-col gap-3 rounded-[12px] border border-[#ff5a7a55] bg-[#ff5a7a0f] p-4">
            <label className="flex flex-col gap-1.5 text-[13px] text-[#d6d0e6]">
              <span>Type <b className="font-mono text-white">{CONFIRM_WORD}</b> to acknowledge {fmtNum(openInstances)} call-outs on {where}.</span>
              <input value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" spellCheck={false} className={`${fieldClass} h-9 font-mono`} autoFocus />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <DevButton tone="danger" disabled={busy || typed.trim().toLowerCase() !== CONFIRM_WORD} onClick={() => void run()}>{busy ? "Acknowledging…" : `Acknowledge ${fmtNum(openInstances)}`}</DevButton>
              <DevButton disabled={busy} onClick={() => { setAsking(false); setTyped(""); setError(null); }}>Cancel</DevButton>
              {error && <span role="alert" className="text-[13px]" style={{ color: C.red }}>{error}</span>}
            </div>
          </div>
        )}
    </Card>
  );
}

/** Jobs that change or clear saved data. Only Acknowledge all runs from here so far. */
export function Maintenance() {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[28px] font-semibold tracking-[-0.02em]">Maintenance</h1>
        <p className="m-0 max-w-[720px] text-sm leading-normal text-[#8d84a6]">Jobs that change or clear saved data. Each asks before it runs.</p>
      </div>
      <div className="flex flex-wrap items-stretch gap-3.5">
        <AckAll />
        <Card title="Backup and retention" sub="not scheduled" right={<span className="text-xs" style={{ color: C.amber }}>runs by hand</span>} className="flex-[1_1_420px]">
          <p className="m-0 text-[13px] leading-normal text-[#8d84a6]">
            Retention (backlog item 37) is a script run on CGSPH; its nightly cron is not installed yet, so old rows pile up until someone runs it.
          </p>
          <NotYet item="Backlog item 37 · 39">Back up now and Run retention now need a server job the console can start; until then they run on the server by hand.</NotYet>
        </Card>
      </div>
      <Card title="Action log" sub="who ran what, when">
        <NotYet item="Backlog item 39">Acknowledge all already leaves an audit entry in the database. A list of maintenance runs to read here comes later.</NotYet>
      </Card>
    </>
  );
}
