import type { ReactNode } from "react";
import type { TabId } from "@/lib/types";

/**
 * Skeleton loaders: grey shapes that trace a page's main containers (title, KPI tiles, panels, table rows) while
 * its data is on the way, so the page keeps its shape instead of flashing empty. Colours come from the theme tokens,
 * so they read on the floor (light) and in the Developer area (dark). The shimmer stops under reduced motion.
 */

/** One block of the skeleton. */
export function Bone({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`skeleton block rounded-8 ${className}`} />;
}

/** Wraps a skeleton: announced once as loading, hidden from the reading order otherwise. */
function Frame({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <section role="status" aria-busy="true" aria-label={label} className="flex flex-col gap-6">
      {note && <p className="m-0 text-[13px] font-medium text-muted">{note}</p>}
      {children}
    </section>
  );
}

function Title({ action = 0 }: { action?: number }) {
  return (
    <div className="flex flex-wrap items-end gap-4">
      <div className="flex flex-col gap-2.5"><Bone className="h-3 w-16" /><Bone className="h-8 w-64" /></div>
      <div className="flex-1" />
      {Array.from({ length: action }, (_, i) => <Bone key={i} className="h-[38px] w-36 !rounded-20" />)}
    </div>
  );
}

/** A row of KPI tiles, shaped like KpiTile. */
export function KpiSkeleton({ count, min = 150 }: { count: number; min?: number }) {
  return (
    <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(auto-fit,minmax(${min}px,1fr))` }}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col gap-3 rounded-16 bg-[var(--surface-card)] px-[18px] py-4">
          <Bone className="h-3 w-24" />
          <Bone className="h-7 w-16" />
          <Bone className="h-2.5 w-28" />
        </div>
      ))}
    </div>
  );
}

/** Table rows, for a table whose page is still loading (the ledger, the investigation register). */
export function RowsSkeleton({ rows = 8, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div aria-hidden="true" className="flex flex-col">
      <div className="flex gap-6 border-b border-[var(--border-row)] px-5 py-3">
        {Array.from({ length: cols }, (_, c) => <Bone key={c} className="h-2.5 flex-1" />)}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex items-center gap-6 border-b border-[var(--border-row)] px-5 py-3.5 last:border-0">
          {Array.from({ length: cols }, (_, c) => <Bone key={c} className={`h-3 flex-1 ${(r + c) % 3 === 0 ? "max-w-[60%]" : ""}`} />)}
        </div>
      ))}
    </div>
  );
}

/** A panel: a head (title, a few controls) over a body. */
function Panel({ className = "", tools = 2, children }: { className?: string; tools?: number; children: ReactNode }) {
  return (
    <div className={`panel min-w-0 ${className}`}>
      <div className="flex min-h-[38px] items-center gap-3 border-b border-pale-purple px-5 py-3.5">
        <Bone className="h-5 w-40" />
        <div className="flex-1" />
        {Array.from({ length: tools }, (_, i) => <Bone key={i} className="h-8 w-28 !rounded-20" />)}
      </div>
      {children}
    </div>
  );
}

/** Stacked cards, for the trigger feed and the agent grid. */
function Cards({ count, height }: { count: number; height: string }) {
  return (
    <div className="flex flex-col gap-2.5 p-4">
      {Array.from({ length: count }, (_, i) => <Bone key={i} className={`w-full !rounded-15 ${height}`} />)}
    </div>
  );
}

function Bars() {
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      {[86, 64, 52, 40, 28, 18].map(w => (
        <div key={w} className="grid grid-cols-[150px_minmax(0,1fr)_36px] items-center gap-3">
          <Bone className="h-3 w-28" />
          <Bone className="h-3.5" />
          <Bone className="h-3 w-6" />
        </div>
      ))}
    </div>
  );
}

const SHAPES: Partial<Record<TabId, () => ReactNode>> = {
  console: () => (
    <>
      <KpiSkeleton count={7} />
      <div className="flex flex-wrap items-start gap-6">
        <Panel className="flex-[1_1_560px]" tools={1}><Cards count={5} height="h-14" /></Panel>
        <Panel className="max-w-[440px] flex-[1_1_340px]" tools={0}><Cards count={3} height="h-[132px]" /></Panel>
      </div>
    </>
  ),
  dash: () => (
    <>
      <Title action={2} />
      <KpiSkeleton count={5} min={170} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,440px),1fr))] gap-6">
        <Panel tools={0}><Bars /></Panel>
        <Panel tools={0}><Bars /></Panel>
      </div>
      <Panel tools={3}><RowsSkeleton rows={5} cols={7} /></Panel>
    </>
  ),
  ledger: () => (
    <>
      <Title action={1} />
      <KpiSkeleton count={5} min={170} />
      <Panel tools={3}><RowsSkeleton rows={10} cols={7} /></Panel>
    </>
  ),
  rules: () => (
    <>
      <Title />
      <Bone className="h-12 w-full !rounded-15" />
      <Panel tools={0}><RowsSkeleton rows={9} cols={6} /></Panel>
    </>
  ),
  myview: () => (
    <>
      <Title />
      <KpiSkeleton count={4} />
      <Panel tools={0}><Cards count={4} height="h-14" /></Panel>
    </>
  ),
  dev: () => (
    <>
      <Title />
      <KpiSkeleton count={4} min={240} />
      <div className="flex flex-wrap items-stretch gap-3.5">
        <Panel className="flex-[3_1_560px]" tools={0}><Cards count={3} height="h-16" /></Panel>
        <Panel className="flex-[2_1_360px]" tools={0}><Cards count={3} height="h-10" /></Panel>
      </div>
    </>
  ),
};

/** The skeleton of a whole tab, by tab id; a plain title and panel for any other page. */
export function PageSkeleton({ tab, note }: { tab?: TabId; note?: string }) {
  const shape = (tab && SHAPES[tab]) ?? (() => <><Title /><Panel><RowsSkeleton /></Panel></>);
  return <Frame label="Loading" note={note}>{shape()}</Frame>;
}
