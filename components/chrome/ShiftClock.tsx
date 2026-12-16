"use client";

import { clock } from "@/lib/engine/format";
import { floorZoneAbbr } from "@/lib/floorTime";
import { useConsole } from "@/lib/client/store";

/**
 * The floor's shift clock in US Eastern time, in the navbar just left of the viewer chip. It reads the floor's tick on
 * its own, so the bars around it do not re-render every second. Hidden on phones; the "Shift clock" label shows on wide screens.
 */
export function ShiftClock() {
  const ready = useConsole(s => s.status === "ready");
  const t = useConsole(s => s.t);
  return (
    <div className="hidden shrink-0 items-baseline gap-2 sm:flex">
      <span className="hidden text-[13px] text-muted xl:inline">Shift clock</span>
      <span className="num text-base font-semibold">{ready ? clock(t) : "--:--:--"}</span>
      <span className="text-[13px] font-semibold text-muted" title="US Eastern time">{floorZoneAbbr(new Date(), "America/New_York")}</span>
    </div>
  );
}
