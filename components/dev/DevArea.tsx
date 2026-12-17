"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { DevStatusContext, STALE_AFTER, useDevStatusPoll } from "@/lib/client/devStatus";
import { useConsole } from "@/lib/client/store";
import type { DevStatus } from "@/lib/server/devStatus";
import { C } from "./ui";

export const SECTIONS = [
  { href: "/developer", label: "Overview" },
  { href: "/developer/health", label: "Health" },
  { href: "/developer/feeds", label: "Feeds & tokens" },
  { href: "/developer/data", label: "Data & demo" },
  { href: "/developer/maintenance", label: "Maintenance" },
  { href: "/developer/access", label: "Access" },
  { href: "/developer/alerts", label: "Alerts & testing" },
] as const;

/** The small note after a section's name: what needs a look there. */
function metaOf(href: string, s: DevStatus | null, feed: string): { text: string; color: string } | null {
  if (!s) return null;
  switch (href) {
    case "/developer/health": {
      const bad = (s.writes?.dropped ?? 0) > 0 || (s.writes?.failing ?? 0) > 0 || !!s.dbError;
      return bad ? { text: "check", color: C.amber } : { text: "ok", color: C.green };
    }
    case "/developer/feeds": {
      const n = s.orgs.filter(o => o.token && o.staleFor >= STALE_AFTER).length;
      return n ? { text: String(n), color: C.amber } : null;
    }
    case "/developer/data":
      return feed === "demo" ? { text: "demo", color: C.violet } : feed === "sim" ? { text: "sim", color: C.violet } : null;
    default:
      return null;
  }
}

/** The status line under the strip: server, commit and when it last answered. */
function StatusLine({ s, error }: { s: DevStatus | null; error: string | null }) {
  if (error) return <span className="font-mono text-xs" style={{ color: C.red }}>{error}</span>;
  if (!s) return <span className="font-mono text-xs text-[#6f6789]">reading the server…</span>;
  return (
    <span className="num truncate font-mono text-xs text-[#8d84a6]">
      {s.server.commit ?? "no commit"} · {s.server.store} · node {s.server.node} · read {new Date(s.at).toLocaleTimeString("en-US", { hour12: false, timeZone: "America/New_York" })} ET
    </span>
  );
}

/**
 * The Developer area (backlog item 39): everything only developers (rtmdevs) do, in one dark area with its own
 * sections. The console shell keeps its navbar; this fills the page under it. The tab shows only for developers, and
 * the shell sends anyone else to their first tab; the server checks rtmdevs on every call these sections make.
 */
export function DevArea({ children }: { children: ReactNode }) {
  const dev = useConsole(s => s.me?.dev ?? false);
  const feed = useConsole(s => s.feed);
  const pathname = usePathname();
  const state = useDevStatusPoll();
  if (!dev) return null;
  const current = SECTIONS.find(x => x.href !== "/developer" && pathname.startsWith(x.href))?.href ?? "/developer";

  return (
    <DevStatusContext.Provider value={state}>
      <div className="-mx-4 -mb-10 -mt-6 flex flex-1 flex-col font-ui text-[#ece8f6] sm:-mx-8">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-[#221839] px-4 pt-2 sm:px-7">
          <nav aria-label="Developer sections" className="scrollbar-none -mb-px flex min-w-0 flex-1 gap-0.5 overflow-x-auto text-sm">
            {SECTIONS.map(x => {
              const on = x.href === current;
              const meta = metaOf(x.href, state.status, feed);
              return (
                <Link
                  key={x.href} href={x.href} aria-current={on ? "page" : undefined}
                  className={`shrink-0 whitespace-nowrap px-3.5 pb-3 pt-3.5 no-underline transition-colors duration-150 ${on ? "font-medium text-white shadow-[inset_0_-2px_0_#a98bff]" : "text-[#8d84a6] hover:text-[#d6d0e6]"}`}
                >
                  {x.label}
                  {meta && <span className="ml-2 font-mono text-xs" style={{ color: meta.color }}>{meta.text}</span>}
                </Link>
              );
            })}
          </nav>
          <div className="hidden min-w-0 pb-1 lg:block"><StatusLine s={state.status} error={state.error} /></div>
        </div>
        <div className="flex flex-1 flex-col gap-6 px-4 pb-10 pt-7 sm:px-7">{children}</div>
      </div>
    </DevStatusContext.Provider>
  );
}
