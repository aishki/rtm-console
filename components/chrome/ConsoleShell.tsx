"use client";

import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { DEV_TOOLS } from "@/lib/client/devSettings";
import { usePerms } from "@/lib/client/hooks";
import { connect, disconnect, useConsole } from "@/lib/client/store";
import { TABS } from "@/lib/ui/palette";
import { api, signOut } from "@/lib/client/api";
import { DENIED_TEXT, type DeniedKind } from "@/lib/client/signIn";
import { loadingText } from "@/lib/client/floorMenu";
import { PurpleButton } from "@/components/ui/buttons";
import { BitsLogo, CarelonLogo } from "@/components/ui/LogoLockup";
import type { FloorChoice } from "@/lib/types";
import { ContextBar } from "./ContextBar";
import { DevBar } from "./DevBar";
import { FloorSwitcher } from "./FloorSwitcher";
import { Navbar } from "./Navbar";
import { NudgePopup } from "./NudgePopup";
import { useDemoKeys } from "@/lib/client/demoKeys";
import { ToastStack } from "./ToastStack";
import { themeArrived } from "./themeReveal";

/** Notes on the left, wrapping as one block; the credit on the right, centred against however many lines the notes take. */
function Footer() {
  return (
    <footer className="flex flex-wrap items-center gap-x-10 gap-y-4 border-t border-purple bg-[var(--surface-header)] px-8 py-[18px] text-xs leading-normal text-muted">
      <div className="flex min-w-0 flex-[1_1_480px] flex-wrap gap-x-8 gap-y-2">
        <span><b className="text-ink">Data source:</b> the rules engine binds to the Gencloud/NiceIEX real-time API.</span>
        <span><b className="text-ink">Escalation ladder:</b> Nudge, then Leader, then Ops (per-rule routes configurable).</span>
        <span><b className="text-ink">3× rule:</b> the third instance assigns an incident number and opens an investigation.</span>
        <span><b className="text-ink">Views:</b> TL sees direct reports · Manager sees their span, incident tiles and rules admin · Admin sees everything · Senior Leader sees dashboards · Agent sees their own pop-ups.</span>
      </div>
      <div className="ml-auto flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2">
        <span className="inline-flex items-center gap-2">Powered by <BitsLogo height={28} /></span>
        <span>© 2026 CGSPH. All rights reserved.</span>
      </div>
    </footer>
  );
}

/**
 * The floor switcher on the starting and no-access pages, read from GET /api/floor (there is no stream): someone
 * viewing an org that has not started (an Admin who chose one without a token, say) can switch away. A floor that
 * still shows nothing says why under the switcher; a floor that lets them in brings the console back.
 */
function DeniedFloorSwitcher() {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.floors>> | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.floors().then(r => { if (live) setInfo(r); }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (!info) return null;
  const choose = async (floor: FloorChoice) => {
    setMessage(null);
    try {
      const res = await api.setFloor(floor);
      setMessage(res.notice);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "That did not go through. Try again.");
    }
    setInfo(await api.floors().catch(() => info));
  };
  return (
    <div className="flex flex-col items-center gap-2">
      <FloorSwitcher floor={info.floor} orgs={info.orgs} canPrivateFloors={info.canPrivateFloors} onChoose={choose} />
      {message && <p className="m-0 text-[13px] text-muted">{message}</p>}
    </div>
  );
}

/**
 * Signed in but not let onto the floor: the server's text full-page, instead of the console, with the floor switcher
 * (when there is another floor to choose) and Sign out (a shared PC needs the next person to get in). The store tries
 * again every 15 seconds while the floor is starting and every minute when the person is not on it, and the console
 * comes back once they are let in.
 */
function DeniedPage({ kind }: { kind: DeniedKind }) {
  const [leaving, setLeaving] = useState(false);
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-page px-4 text-center text-ink">
      <CarelonLogo height={22} />
      <div className="panel flex w-full max-w-[480px] flex-col items-center gap-5 px-7 py-8">
        <p role="alert" className="m-0 text-base leading-normal text-strong">{DENIED_TEXT[kind]}</p>
        <DeniedFloorSwitcher />
        <PurpleButton disabled={leaving} onClick={() => { setLeaving(true); void signOut(); }}>{leaving ? "Signing out…" : "Sign out"}</PurpleButton>
      </div>
    </main>
  );
}

/**
 * Until the floor's first snapshot (at sign-in, or after choosing another floor): which floor is loading, instead of
 * an empty page or the previous floor's data. A routine reconnect keeps the console on screen and never shows this.
 */
function FloorLoading() {
  const loadingFloor = useConsole(s => s.loadingFloor);
  return (
    <div role="status" aria-live="polite" className="panel mx-auto mt-16 flex w-full max-w-[420px] flex-col items-center gap-3 px-7 py-8 text-center">
      <span aria-hidden="true" className="h-7 w-7 rounded-full border-[3px] border-pale-purple border-t-purple motion-safe:animate-spin" />
      <p className="m-0 text-base font-semibold text-strong">{loadingText(loadingFloor)}</p>
      <p className="m-0 text-[13px] text-muted">A large floor can take a few seconds.</p>
    </div>
  );
}

/** Layout chrome plus the live connection. Pages render only for roles that may open them. */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const status = useConsole(s => s.status);
  const perms = usePerms();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => { void connect(); return disconnect; }, []);
  useDemoKeys();

  const current = TABS.find(t => pathname === t.href || pathname.startsWith(t.href + "/"))?.id;
  const allowed = !!perms && !!current && perms.tabs.includes(current);
  // If the current tab is hidden for this role, open the first allowed tab.
  const fallback = perms && !allowed ? TABS.find(t => t.id === perms.tabs[0])?.href : undefined;
  useEffect(() => { if (fallback) router.replace(fallback); }, [fallback, router]);

  // The Developer area is dark from edge to edge, header and footer included. Crossing in or out from the navbar runs
  // the circle reveal (themeReveal.ts); it waits for this, the new theme on the page, before it uncovers it.
  const dev = current === "dev";
  useLayoutEffect(() => { themeArrived(pathname); }, [pathname]);

  if (status === "no-access" || status === "starting" || status === "not-connected") return <DeniedPage kind={status} />;

  return (
    <div data-theme={dev ? "dev" : undefined} className="flex min-h-screen flex-col bg-page text-sm text-ink">
      <header className="sticky top-0 z-40 bg-[var(--surface-header)]">
        {/* TODO(prod): development-only controls; remove with DevBar.tsx before production. */}
        {DEV_TOOLS && <DevBar />}
        <Navbar current={allowed ? current : undefined} />
        {/* View as, the floor switcher and the feed pill are for the floor; the Developer area has its own. */}
        {!dev && <ContextBar />}
      </header>
      <main className="flex min-w-0 flex-1 flex-col gap-6 px-4 pb-10 pt-6 sm:px-8">
        {/* Nobody signed in: the store is already sending the browser to the sign-in screen. */}
        {status === "connecting" ? <FloorLoading /> : status !== "unauthorized" && allowed ? children : null}
      </main>
      <Footer />
      <ToastStack />
      <NudgePopup />
    </div>
  );
}
