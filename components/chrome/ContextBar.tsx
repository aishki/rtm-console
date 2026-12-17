"use client";

import { ROLE_LABEL } from "@/lib/engine/rules";
import { enableAlerts, useAlertState } from "@/lib/client/alerts";
import { api, attempt } from "@/lib/client/api";
import { usePerms } from "@/lib/client/hooks";
import { useConsole } from "@/lib/client/store";
import { useDevSettings } from "@/lib/client/devSettings";
import { chosenMessage } from "@/lib/client/floorMenu";
import { orgOf } from "@/lib/orgs";
import type { FloorChoice } from "@/lib/types";
import { PurpleButton } from "@/components/ui/buttons";
import { FloorSwitcher } from "./FloorSwitcher";
import { ViewAs } from "./ViewAs";

/**
 * True once the feed has been silent for longer than the "Gencloud not responding" rule's
 * threshold (30 s by default). Shorter gaps are normal: the queue poll lands every 5 seconds.
 */
function useFeedDown(): boolean {
  const staleFor = useConsole(s => s.staleFor);
  const limit = useConsole(s => s.rules.find(r => r.id === "gnr")?.thr ?? 30);
  return staleFor > limit;
}

function useFeedPill() {
  const status = useConsole(s => s.status);
  const mode = useConsole(s => s.mode);
  const replay = useConsole(s => s.replay);
  const staleFor = useConsole(s => s.staleFor);
  const down = useFeedDown();
  const sim = useConsole(s => s.feed === "sim");
  const demo = useConsole(s => s.feed === "demo");
  const cueAgent = useConsole(s => s.cueAgent);
  const realNames = useConsole(s => s.realNames);
  const loading = useConsole(s => s.agentsLoading);
  const org = useConsole(s => s.genesysOrg);
  const where = org ? `${orgOf(org).name} · ${orgOf(org).region}` : "Gencloud/NICE API";
  if (status !== "ready") return { bg: "#F5F5F5", fg: "#5C5C6F", dot: "#929299", text: status === "unauthorized" ? "Not signed in" : "Connecting…" };
  if (mode === "replay" && replay) return { bg: "#EBE4FF", fg: "#5009B5", dot: "#5009B5", text: `Data replay · ${replay.agents} agents · ${replay.events} events${replay.done ? " · complete" : ""}` };
  // The demo floor is never shown as live: its people and activity are invented.
  if (demo) return { bg: "#EBE4FF", fg: "#5009B5", dot: "#5009B5", text: loading ? "Demo floor · preparing the shift…" : cueAgent ? `Demo floor · cue agent ${cueAgent}` : "Demo floor", pulse: loading };
  if (down) return { bg: "#FDF3D7", fg: "#7A5300", dot: "#F2BC35", text: sim ? `Simulation · feed stale ${staleFor}s` : `Gencloud not responding · feed stale ${staleFor}s` };
  if (sim) return { bg: "#EBE4FF", fg: "#5009B5", dot: "#5009B5", text: realNames ? "Simulation · real names, invented activity" : "Simulation · sample floor" };
  if (loading) return { bg: "#D9F5F5", fg: "#028283", dot: "#00BBBA", text: `Live feed · ${where} · loading agent states…`, pulse: true };
  return { bg: "#D9F5F5", fg: "#028283", dot: "#00BBBA", text: `Live feed · ${where}` };
}

/** The floor this session views, from the stream; choosing another re-opens the stream onto it. */
function HeaderFloorSwitcher() {
  const ready = useConsole(s => s.status === "ready");
  const floor = useConsole(s => s.floor);
  // While a chosen floor loads, the switcher already names it (and another can still be chosen).
  const loadingFloor = useConsole(s => s.loadingFloor);
  const orgs = useConsole(s => s.orgs);
  const canPrivate = useConsole(s => s.canPrivateFloors);
  const toast = useConsole(s => s.toast);
  const choose = async (id: FloorChoice) => {
    const res = await attempt(api.setFloor(id));
    if (res) toast("info", ...chosenMessage(res));
  };
  return <FloorSwitcher floor={ready ? floor : loadingFloor} orgs={orgs} canPrivateFloors={canPrivate} onChoose={choose} />;
}

/**
 * Under the navbar: who you are viewing as (for developers, the View as selectors) and what that role covers, the desktop-alert
 * opt-in, the floor switcher, feed status. The other developer controls
 * (data source, notification switches) live in the dev bar above.
 */
export function ContextBar() {
  const view = useConsole(s => s.view);
  const canViewAs = useConsole(s => s.people !== null);
  const who = useConsole(s => s.viewerName);
  const ready = useConsole(s => s.status === "ready");
  const isReplay = useConsole(s => s.mode === "replay");
  const toast = useConsole(s => s.toast);
  const perms = usePerms();
  // The dev bar's switch can mute alerts the browser allows; without the dev bar it is always on.
  const permission = useAlertState();
  const desktopOn = useDevSettings(s => s.desktop);
  const alerts = permission === "granted" && !desktopOn ? "muted" : permission;
  const turnOnAlerts = async () => {
    const state = await enableAlerts();
    if (state === "granted") toast("info", "Desktop alerts are on", "Nudges and escalations will pop up on this computer, even with the browser minimized.");
    else if (state === "denied") toast("warn", "Desktop alerts are blocked", "Allow notifications for this site in the browser's site settings, then reload.");
  };

  return (
    // One line at every width: nothing wraps. As the screen narrows the role description shortens first, then the feed
    // pill's text and the floor switcher's label. Below 1024px the View as label drops out, and below 768px the feed pill is just its dot.
    <div className="flex min-h-[52px] flex-nowrap items-center gap-x-2 whitespace-nowrap bg-white px-2.5 py-2.5 sm:px-8 lg:gap-x-4 shadow-[inset_0_-1px_0_var(--border-hairline)]">
      {canViewAs ? <ViewAs /> : view && (
        <span className="inline-flex h-6 shrink-0 items-center rounded-pill bg-tint px-2.5 text-xs font-semibold text-purple-900">{ROLE_LABEL[view.role]}</span>
      )}
      <span className="hidden min-w-0 flex-1 truncate text-[13px] text-muted sm:block" title={view && perms ? perms.desc(who) : undefined}>{view && perms ? perms.desc(who) : ""}</span>
      {isReplay && perms?.replay && (
        <PurpleButton
          variant="outline" compact className="shrink-0"
          onClick={async () => { if (await attempt(api.exitReplay().then(() => true))) toast("info", "Back to the live feed", "Replay results were cleared."); }}
        >
          Exit replay
        </PurpleButton>
      )}
      {ready && alerts === "default" && (
        <PurpleButton variant="outline" compact className="shrink-0" onClick={() => void turnOnAlerts()}>
          <BellIcon />Enable desktop alerts
        </PurpleButton>
      )}
      {ready && alerts === "granted" && (
        <span className="hidden shrink-0 items-center gap-1.5 text-[13px] font-semibold text-success-text xl:inline-flex"><BellIcon />Desktop alerts on</span>
      )}
      <span aria-hidden="true" className="hidden h-5 w-px shrink-0 bg-hairline md:block" />
      <div className="min-w-[48px] shrink sm:min-w-[96px]"><HeaderFloorSwitcher /></div>
      <FeedPill />
    </div>
  );
}

/** Dark stand-ins for the pill's light colours: the brand purple is too deep to read on the Developer area's black. */
const DARK_DOT: Record<string, string> = { "#5009B5": "#a98bff", "#929299": "#8d84a6" };

/**
 * The feed pill: which feed the floor runs on and whether it is answering. In the header's context row on the floor,
 * and at the top of the Developer Overview (dark), where that row is hidden.
 */
export function FeedPill({ dark = false, className = "" }: { dark?: boolean; className?: string }) {
  const feed = useFeedPill();
  const dot = dark ? DARK_DOT[feed.dot] ?? feed.dot : feed.dot;
  const style = dark ? { background: `${dot}1f`, color: dot, boxShadow: `inset 0 0 0 1px ${dot}40` } : { background: feed.bg, color: feed.fg };
  return (
    <div className={`inline-flex h-8 min-w-0 items-center gap-2 rounded-pill px-3.5 text-[13px] font-semibold max-md:shrink-0 ${className}`} style={style} title={feed.text}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${"pulse" in feed && feed.pulse ? "animate-pulse" : ""}`} style={{ background: dot }} />
      <span className={`truncate ${dark ? "" : "hidden md:inline"}`}>{feed.text}</span>
    </div>
  );
}

function BellIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.5a3.5 3.5 0 0 0-3.5 3.5v2.3L3.3 10.6h9.4L11.5 8.3V6A3.5 3.5 0 0 0 8 2.5ZM6.6 12.6a1.5 1.5 0 0 0 2.8 0" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
