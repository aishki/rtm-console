"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useFadeShut } from "@/components/ui/useFadeShut";
import { ROLE_LABEL } from "@/lib/engine/rules";
import { signOut } from "@/lib/client/api";
import { useConsole } from "@/lib/client/store";

/**
 * The signed-in person in the navbar's top right: their initials, own name and role (whoever they are viewing as).
 * Clicking it opens a small account menu with their Domain ID and Sign out. It behaves like a native menu button:
 * Enter, Space or the down arrow open it with the first item focused, the arrows move, Escape closes it and gives focus
 * back, and a click outside or Tab away closes it.
 */
export function ProfileMenu() {
  const me = useConsole(s => s.me);
  const view = useConsole(s => s.view);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const { shut, reopen, fading } = useFadeShut(boxRef, setOpen);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) shut(); };
    document.addEventListener("mousedown", outside);
    boxRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener("mousedown", outside);
  }, [open, shut]);

  if (!me) return null;
  const initials = me.name.split(/\s+/).filter(Boolean).map(w => w[0]).join("").slice(0, 2).toUpperCase();
  const viewingAs = view && view.role !== me.role ? ROLE_LABEL[view.role] : null;

  const close = () => { shut(); btnRef.current?.focus(); };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(boxRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => items[(i + items.length) % items.length]?.focus();
    const keys: Record<string, () => void> = {
      ArrowDown: () => go(at + 1), ArrowUp: () => go(at - 1), Home: () => go(0), End: () => go(items.length - 1),
      Escape: close, Tab: shut,
    };
    const run = keys[e.key];
    if (!run) return;
    if (e.key !== "Tab") e.preventDefault();
    run();
  };

  return (
    <div ref={boxRef} className="relative">
      <button
        ref={btnRef} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-label={`Account: ${me.name}`}
        onClick={() => { if (open && !fading()) shut(); else { reopen(); setOpen(true); } }}
        onKeyDown={e => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
        className={`-mr-2 flex items-center gap-3 rounded-8 py-1.5 pl-1.5 pr-2 text-left outline-none transition-colors duration-200 ease-standard hover:bg-pale-purple focus-visible:shadow-[0_0_0_2px_var(--purple)] ${open ? "bg-pale-purple" : ""}`}
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-30 bg-primary-300 text-sm font-semibold text-purple">{initials}</span>
        <span className="hidden flex-col gap-0.5 w560:flex">
          <span className="whitespace-nowrap text-sm font-semibold text-ink">{me.name}</span>
          <span className="whitespace-nowrap text-xs text-muted">{viewingAs ? `Viewing as ${viewingAs}` : ROLE_LABEL[me.role]}</span>
        </span>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" className={`hidden shrink-0 text-muted transition-transform duration-200 ease-standard w560:block ${open ? "rotate-180" : ""}`}>
          <path d="m2.2 4.3 3.8 3.8 3.8-3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          id={id} role="menu" aria-label="Account" onKeyDown={onMenuKey}
          className="absolute right-0 top-[calc(100%+6px)] z-[110] flex w-[260px] max-w-[calc(100vw-32px)] origin-top-right animate-[menu-in_180ms_cubic-bezier(0.65,0,0.35,1)] flex-col rounded-8 border border-hairline bg-white py-1 text-left font-brand text-[13px] text-ink shadow-[0_12px_32px_rgba(35,30,51,0.16)]"
        >
          <div className="flex items-center gap-3 px-3 pb-2.5 pt-2">
            <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-30 bg-primary-300 text-[13px] font-semibold text-purple">{initials}</span>
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-sm font-semibold">{me.name}</span>
                {me.dev && <span className="shrink-0 rounded-pill bg-pale-purple px-1.5 text-[11px] font-semibold text-purple">Dev</span>}
              </span>
              <span className="truncate text-xs text-muted">{me.domainId} · {ROLE_LABEL[me.role]}</span>
            </span>
          </div>
          <div className="border-t border-hairline" />
          <button
            type="button" role="menuitem" tabIndex={-1} disabled={leaving}
            onClick={() => { setLeaving(true); void signOut(); }}
            className="mx-1 mt-1 flex items-center gap-2.5 rounded-4 px-2 py-2 text-left outline-none hover:bg-pale-purple focus-visible:bg-pale-purple disabled:cursor-wait disabled:opacity-60"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0 text-muted">
              <path d="M6 2.75H3.75a1 1 0 0 0-1 1v8.5a1 1 0 0 0 1 1H6M10.5 11l3-3-3-3M13.25 8H6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {leaving ? "Signing out…" : "Sign out"}
          </button>
        </div>
      )}
    </div>
  );
}
