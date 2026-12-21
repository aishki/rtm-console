"use client";

import { Fragment, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useFadeShut } from "@/components/ui/useFadeShut";
import { type FloorEntry, floorEntries, floorLabel } from "@/lib/client/floorMenu";
import { orgOf } from "@/lib/orgs";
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
 * "Not connected" for an org with no Genesys token), and for developers (rtmdevs) their own simulator and demo floor.
 * Only this session changes. Hidden when there is nothing to switch to (one org and not a developer).
 */
export function FloorSwitcher({ floor, orgs, canPrivateFloors, onChoose }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const { shut, reopen, fading } = useFadeShut(boxRef, setOpen);
  const entries = floorEntries(orgs, canPrivateFloors);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) shut(); };
    document.addEventListener("mousedown", outside);
    // The chosen floor takes focus, so the arrow keys start from it.
    boxRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    return () => document.removeEventListener("mousedown", outside);
  }, [open, shut]);

  if (!floor || entries.length < 2) return null;

  const choose = async (e: FloorEntry) => {
    shut();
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
      Escape: () => { shut(); btnRef.current?.focus(); }, Tab: shut,
    };
    const run = keys[e.key];
    if (!run) return;
    if (e.key !== "Tab") e.preventDefault();
    run();
  };

  const cur = floorParts(floor);
  return (
    <div ref={boxRef} className="relative min-w-0">
      <button
        ref={btnRef} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={busy}
        aria-label={`Floor: ${floorLabel(floor)}`} title="Choose the floor you view. Only your console changes."
        onClick={() => { if (open && !fading()) shut(); else { reopen(); setOpen(true); } }} onKeyDown={e => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
        className={`inline-flex h-8 max-w-full items-center gap-2 rounded-8 px-2.5 text-[13px] text-purple-900 outline-none transition-colors duration-200 ease-standard enabled:hover:bg-pale-purple focus-visible:shadow-[0_0_0_2px_var(--purple)] disabled:cursor-wait disabled:opacity-60 ${open ? "bg-pale-purple" : ""}`}
      >
        <span className="truncate font-semibold">{cur.name}</span>
        {cur.detail && <span className="hidden shrink-0 text-muted xl:inline">{cur.detail}</span>}
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" className={`shrink-0 text-muted transition-transform duration-200 ease-standard ${open ? "rotate-180" : ""}`}>
          <path d="m2.2 4.3 3.8 3.8 3.8-3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          id={id} role="menu" aria-label="Floor" onKeyDown={onMenuKey}
          className="absolute left-0 top-[calc(100%+6px)] z-[110] flex w-[300px] max-w-[calc(100vw-32px)] origin-top-left animate-[menu-in_180ms_cubic-bezier(0.65,0,0.35,1)] flex-col rounded-8 border border-hairline bg-white p-1 text-left font-brand text-[13px] text-ink shadow-[0_12px_32px_rgba(35,30,51,0.16)]"
        >
          {entries.map((e, i) => {
            const on = e.id === floor;
            const parts = floorParts(e.id);
            // A heading over each group: the person's orgs, then the developer floors.
            const heading = i === 0 ? "Your floors" : !entries[i - 1].role !== !e.role ? "Developer" : null;
            return (
              <Fragment key={e.id}>
                {heading && (
                  <div role="presentation" className={`pb-1 pl-8 pr-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted ${i > 0 ? "mt-1 border-t border-hairline pt-2.5" : "pt-1.5"}`}>{heading}</div>
                )}
                <button
                  type="button" role="menuitemradio" aria-checked={on} tabIndex={-1} onClick={() => void choose(e)}
                  className={`flex items-center gap-2 rounded-4 px-2 py-1.5 text-left outline-none hover:bg-pale-purple focus-visible:bg-pale-purple ${on ? "bg-[var(--surface-tint)]" : ""}`}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className={`shrink-0 text-purple ${on ? "" : "invisible"}`}>
                    <path d="m3.5 8.25 3 3 6-6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className={`truncate font-semibold ${on ? "text-purple" : ""}`}>{parts.name}</span>
                      {e.notConnected && (
                        <span className="shrink-0 rounded-pill bg-[#F5F5F5] px-1.5 text-[11px] font-semibold text-muted" title="This org has no Genesys token yet">Not connected</span>
                      )}
                    </span>
                    <span className="truncate text-xs text-muted">
                      {e.role ? `${parts.detail} · ${e.role}` : parts.blurb}
                    </span>
                  </span>
                </button>
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A floor's name, its region (orgs) and a line on what it is (private floors). */
function floorParts(floor: FloorChoice): { name: string; detail: string | null; blurb: string } {
  if (floor === "sim") return { name: "Simulator", detail: null, blurb: "Invented activity on the real teams" };
  if (floor === "demo") return { name: "Demo floor", detail: null, blurb: "Invented people, cued by you" };
  const o = orgOf(floor);
  return { name: o.name, detail: o.region, blurb: o.region };
}

