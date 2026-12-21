"use client";

import Link from "next/link";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useId, useState, useSyncExternalStore } from "react";
export { ago, span } from "@/lib/client/ago";

// The Developer area's dark look (design Variant D). Colours are kept here so every section matches.
export const C = {
  green: "#3ee0c6", amber: "#ffbf3c", red: "#ff5a7a", violet: "#a98bff", grey: "#6f6789",
} as const;

export const fmtNum = (n: number) => n.toLocaleString("en-US");
/** Dollars, with cents under $100. */
export const fmtUsd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n < 100 ? 2 : 0 });
export function fmtBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = b / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
/** "07:31" in Eastern time, for a timestamp today; with the date otherwise. */
export function etTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => x.toLocaleDateString("en-US", { timeZone: "America/New_York" });
  const time = d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/New_York" });
  return day(d) === day(now) ? time : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })} ${time}`;
}
export function since(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export function Dot({ color, ring = false }: { color: string; ring?: boolean }) {
  return <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: color, boxShadow: ring ? `0 0 0 4px ${color}22` : undefined }} />;
}

export function Card({ title, sub, right, children, className = "", id }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={`flex min-w-0 flex-col gap-3.5 rounded-16 border border-[#221839] bg-[#140d24] p-5 ${className}`}>
      {(title || right) && (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {title && <h2 className="m-0 text-[15px] font-semibold text-[#ece8f6]">{title}</h2>}
          {sub && <span className="text-[13px] text-[#8d84a6]">{sub}</span>}
          {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** A small line of the latest readings. Flat when there are fewer than two. */
export function Spark({ values, color }: { values: number[]; color: string }) {
  const v = values.length > 1 ? values : [0, 0];
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  const pts = v.map((y, i) => `${Math.round((i / (v.length - 1)) * 100)},${values.length > 1 && hi !== lo ? 22 - ((y - lo) / span) * 20 : 12}`).join(" ");
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true" className="h-7 w-full">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export interface TileProps {
  name: string; color: string; state: string; value: string; spark?: number[]; note: ReactNode;
  action?: { label: string; href: string };
  tipHead: string; tip: string;
}

/**
 * The one tile whose tooltip is showing, shared by every tile on the page: opening one closes the others, so a tile
 * that kept focus after a click, or missed its pointer-leave on a fast move, never leaves a second box on screen.
 */
let openTip: string | null = null;
const tipListeners = new Set<() => void>();
function setOpenTip(id: string | null) {
  if (openTip === id) return;
  openTip = id;
  for (const f of tipListeners) f();
}
function useOpenTip(): string | null {
  return useSyncExternalStore(
    cb => { tipListeners.add(cb); return () => { tipListeners.delete(cb); }; },
    () => openTip,
    () => null,
  );
}

/**
 * A KPI tile. Hovering shows what the number means next to the pointer (flipped left past the middle); keyboard focus
 * shows it below. Only one tile's tooltip shows at a time.
 */
export function Tile({ name, color, state, value, spark, note, action, tipHead, tip }: TileProps) {
  const id = useId();
  const open = useOpenTip() === id;
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  // A tile that leaves the page (a section change, a re-render) takes its tooltip with it.
  useEffect(() => () => { if (openTip === id) setOpenTip(null); }, [id]);
  return (
    <div
      tabIndex={0}
      aria-label={`${name}: ${value}, ${state}`}
      onPointerMove={e => {
        if (e.pointerType !== "mouse") return;
        const r = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        setAt({ x: x > r.width / 2 ? x - 316 : x + 16, y: y + 18 });
        setOpenTip(id);
      }}
      onPointerLeave={() => { setAt(null); if (openTip === id) setOpenTip(null); }}
      // Only keyboard focus opens it: a click also focuses the tile, and must not leave the box behind.
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) { setAt(null); setOpenTip(id); } }}
      onBlur={() => { if (openTip === id) setOpenTip(null); }}
      onKeyDown={e => { if (e.key === "Escape" && openTip === id) setOpenTip(null); }}
      className="relative flex min-w-0 flex-col gap-2.5 rounded-16 border border-[#221839] bg-[#140d24] p-4 outline-none transition-colors duration-150 hover:border-[#3a2d5c] focus-visible:border-[#a98bff]"
    >
      <div className="flex items-center gap-2">
        <Dot color={color} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-[#ece8f6]">{name}</span>
        <span className="shrink-0 text-xs" style={{ color }}>{state}</span>
      </div>
      <span className="num font-mono text-[26px] font-medium text-[#ece8f6]">{value}</span>
      <Spark values={spark ?? []} color={color} />
      <div className="flex min-h-6 items-center gap-2 text-xs text-[#8d84a6]">
        <span className="min-w-0 flex-1 truncate">{note}</span>
        {action && <Link href={action.href} className="shrink-0 rounded-8 bg-[#241a3d] px-2.5 py-1 font-medium text-white no-underline hover:bg-[#3a2d5c]">{action.label}</Link>}
      </div>
      {open && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 w-[300px] rounded-[12px] border border-[#3a2d5c] bg-[#241a3d] px-4 py-3.5 text-[13px] leading-[1.55] text-[#d6d0e6] shadow-[0_12px_32px_#0008]"
          style={at ? { left: at.x, top: at.y } : { left: 0, top: "calc(100% + 8px)" }}
        >
          <b className="mb-1 block font-semibold text-white">{tipHead}</b>{tip}
        </div>
      )}
    </div>
  );
}

/**
 * A question mark in a circle, for beside a card title, or `trigger` (a word, dotted underline) in its place. Hovering it
 * or focusing it from the keyboard shows `children` in a card below it; Escape or leaving closes it. Shares the tiles'
 * one-tooltip-at-a-time rule.
 */
export function HelpTip({ label, width = 460, trigger, children }: { label: string; width?: number; trigger?: ReactNode; children: ReactNode }) {
  const id = useId();
  const open = useOpenTip() === id;
  useEffect(() => () => { if (openTip === id) setOpenTip(null); }, [id]);
  const close = () => { if (openTip === id) setOpenTip(null); };
  return (
    <span className="relative inline-flex align-middle" onPointerEnter={e => { if (e.pointerType === "mouse") setOpenTip(id); }} onPointerLeave={close}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? `${id}-tip` : undefined}
        onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setOpenTip(id); }}
        onBlur={close}
        onClick={() => setOpenTip(open ? null : id)}
        onKeyDown={e => { if (e.key === "Escape") close(); }}
        className={trigger
          ? "cursor-help rounded-4 border-0 bg-transparent p-0 text-inherit underline decoration-[#6f6789] decoration-dotted underline-offset-4 outline-none transition-colors duration-150 hover:text-[#ece8f6] hover:decoration-[#a98bff] focus-visible:text-[#ece8f6] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[#a98bff]"
          : "inline-flex size-[18px] cursor-help items-center justify-center rounded-full border border-[#3a2d5c] bg-transparent p-0 text-[11px] font-semibold leading-none text-[#8d84a6] outline-none transition-colors duration-150 hover:border-[#a98bff] hover:text-[#ece8f6] focus-visible:border-[#a98bff] focus-visible:text-[#ece8f6]"}
      >{trigger ?? "?"}</button>
      {open && (
        <div
          id={`${id}-tip`}
          role="tooltip"
          className="absolute left-0 top-[calc(100%+8px)] z-20 max-w-[calc(100vw-48px)] rounded-[12px] border border-[#3a2d5c] bg-[#241a3d] px-4 py-3.5 text-left text-[13px] font-normal leading-[1.55] text-[#d6d0e6] shadow-[0_12px_32px_#0008]"
          style={{ width }}
        >
          {children}
        </div>
      )}
    </span>
  );
}

type Tone = "plain" | "primary" | "danger";
const TONE: Record<Tone, string> = {
  plain: "border border-[#2a2045] bg-transparent text-[#d6d0e6] hover:border-[#3a2d5c] hover:bg-[#1a1230]",
  primary: "bg-[#a98bff] text-[#140d24] hover:bg-[#bfa6ff]",
  danger: "bg-[#ff5a7a] text-[#140d24] hover:bg-[#ff7a93]",
};
export function DevButton({ tone = "plain", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
  return (
    <button
      type="button" {...rest}
      className={`inline-flex h-9 items-center justify-center gap-2 rounded-[10px] px-3.5 text-[13px] font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45 ${TONE[tone]} ${className}`}
    />
  );
}

/** A labelled field for the dark forms. */
export const fieldClass = "w-full rounded-[10px] border border-[#2a2045] bg-[#0d0817] px-3 text-sm text-[#ece8f6] outline-none placeholder:text-[#6f6789] focus:border-[#a98bff]";

/** A part of the design that needs server work first: says which backlog item brings it. */
/** Who owns the AWS account: from NEXT_PUBLIC_AWS_OWNER, so no name is written into this public repo. */
export const AWS_OWNER = process.env.NEXT_PUBLIC_AWS_OWNER?.trim() || "AWS account owner";

/** A small flag naming who has to do a piece of work, because only they can (an account, a permission). */
export function OwnerFlag({ who }: { who: string }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-pill bg-[#F2BC35]/15 px-2 font-sans text-[11px] font-semibold text-[#F2BC35] shadow-[inset_0_0_0_1px_rgba(242,188,53,0.35)]" title={`Only ${who} can do this one`}>
      <svg aria-hidden="true" width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M3 1.5a.75.75 0 0 1 .75.75V3h8.6a.6.6 0 0 1 .48.96L11.2 6.5l1.63 2.54a.6.6 0 0 1-.48.96H3.75v4.25a.75.75 0 0 1-1.5 0V2.25A.75.75 0 0 1 3 1.5Z" /></svg>
      For {who}
    </span>
  );
}

export function NotYet({ item, owner, children }: { item: string; owner?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[12px] border border-dashed border-[#3a2d5c] px-4 py-3.5 text-[13px] leading-normal text-[#8d84a6]">
      <span className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs text-[#a98bff]">{item}</span>{owner && <OwnerFlag who={owner} />}</span>
      <span>{children}</span>
    </div>
  );
}

/** A plain key/value row. */
export function Row({ k, v, tone }: { k: ReactNode; v: ReactNode; tone?: string }) {
  return (
    <div className="flex items-baseline gap-3 border-b border-[#1b1330] py-2 text-[13px] last:border-b-0">
      <span className="min-w-0 flex-1 text-[#8d84a6]">{k}</span>
      <span className="num font-mono text-[#ece8f6]" style={tone ? { color: tone } : undefined}>{v}</span>
    </div>
  );
}
