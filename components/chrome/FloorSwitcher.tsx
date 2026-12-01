"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { type FloorEntry, floorEntries, floorLabel } from "@/lib/client/floorMenu";
import type { FloorChoice, InitMsg } from "@/lib/types";

interface Props {
  /** The floor this session views; null hides the switcher (not known yet, or not let in). */
  floor: FloorChoice | null;
  orgs: InitMsg["orgs"];
  canPrivateFloors: boolean;
  /** Choose another floor. The switcher stays disabled until it settles. */
  onChoose: (floor: FloorChoice) => Promise<unknown>;
}

/**
 * The floor this person views, and a menu of the others: their orgs ("Anthem GBD · US West", with their role there;
 * "Not connected" for an org with no Genesys token), and for Admins their own simulator and demo floor. Only this
 * session changes. Hidden when there is nothing to switch to (one org, not an Admin or Senior Leader).
 */
export function FloorSwitcher({ floor, orgs, canPrivateFloors, onChoose }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const entries = floorEntries(orgs, canPrivateFloors);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", outside);
    // The chosen floor takes focus, so the arrow keys start from it.
    boxRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  if (!floor || entries.length < 2) return null;

  const choose = async (e: FloorEntry) => {
    setOpen(false);
    btnRef.current?.focus();
    if (e.id === floor) return;
    setBusy(true);
    try { await onChoose(e.id); } finally { setBusy(false); }
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(boxRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => items[(i + items.length) % items.length]?.focus();
    const keys: Record<string, () => void> = {
      ArrowDown: () => go(at + 1), ArrowUp: () => go(at - 1), Home: () => go(0), End: () => go(items.length - 1),
      Escape: () => { setOpen(false); btnRef.current?.focus(); }, Tab: () => setOpen(false),
    };
    const run = keys[e.key];
    if (!run) return;
    if (e.key !== "Tab") e.preventDefault();
    run();
  };

  return (
    <div ref={boxRef} className="relative">
      <button
        ref={btnRef} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={busy}
        title="Choose the floor you view. Only your console changes."
        onClick={() => setOpen(!open)} onKeyDown={e => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
        className="inline-flex h-8 items-center gap-2 rounded-pill bg-white px-3.5 text-[13px] font-semibold text-purple-900 shadow-[inset_0_0_0_1px_var(--border-hairline)] transition-colors duration-200 ease-standard enabled:hover:bg-tint disabled:cursor-wait disabled:opacity-60"
      >
        <span>{floorLabel(floor)}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" className={`shrink-0 text-purple transition-transform duration-200 ease-standard ${open ? "rotate-180" : ""}`}>
          <path d="m2.2 4.3 3.8 3.8 3.8-3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          id={id} role="menu" aria-label="Floor" onKeyDown={onMenuKey}
          className="absolute right-0 top-[calc(100%+4px)] z-[110] flex min-w-[300px] max-w-[calc(100vw-32px)] flex-col rounded-8 border border-purple bg-white py-1 text-left font-brand text-[13px] text-ink shadow-[0_12px_32px_rgba(35,30,51,0.16)]"
        >
          {entries.map((e, i) => {
            const on = e.id === floor;
            // The private floors are set apart from the orgs.
            const first = i > 0 && !entries[i - 1].role !== !e.role;
            return (
              <button
                key={e.id} type="button" role="menuitemradio" aria-checked={on} tabIndex={-1} onClick={() => void choose(e)}
                className={`flex items-center gap-2.5 whitespace-nowrap px-3 py-2 text-left outline-none hover:bg-pale-purple focus-visible:bg-pale-purple ${first ? "mt-1 border-t border-hairline pt-2.5" : ""}`}
              >
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${on ? "bg-purple" : "bg-transparent"}`} />
                <span className={`flex-1 ${on ? "font-semibold text-purple" : ""}`}>{e.label}</span>
                {e.notConnected && <span className="rounded-pill bg-[#F5F5F5] px-2 text-xs font-semibold text-muted">Not connected</span>}
                {e.role && <span className="text-xs text-muted">{e.role}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
