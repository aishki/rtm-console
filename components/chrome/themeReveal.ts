"use client";

/**
 * The circle reveal between the floor (light) and the Developer area (dark): a circle grows out of the RTM logo and
 * repaints the page in the other theme. Moves between floor tabs have no transition: the new tab shows its skeleton
 * (components/ui/Skeleton.tsx) at once. Built on the browser's View Transitions API: the old page is captured, the
 * route changes, and the new page is uncovered through a growing clip-path. Browsers without the API,
 * and people who ask for reduced motion, get the plain switch.
 *
 * Two ways in: a click on a navbar tab (revealTo), and the browser's back and forward buttons (the popstate
 * listener below, which holds the event back from Next's router until the old page has been captured).
 */

type Transition = { ready: Promise<void> };
type DocWithTransitions = Document & { startViewTransition?: (update: () => Promise<void>) => Transition };

/** Resolves the running transition's update once the new theme is on the page (see themeArrived). */
let arrived: (() => void) | null = null;
/** The path the page shows now, kept by ConsoleShell: on back or forward the address has already moved on. */
let shownPath = "";

export const isDevPath = (path: string) => path === "/developer" || path.startsWith("/developer/");
/** True when a move from one path to another crosses between the floor and the Developer area. */
const crosses = (from: string, to: string) => isDevPath(from) !== isDevPath(to);

function canReveal(): boolean {
  return typeof (document as DocWithTransitions).startViewTransition === "function"
    && !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Captures the page as it is, runs change (the navigation), and uncovers the new page from the RTM logo. */
function reveal(change: () => void) {
  const box = document.getElementById("rtm-mark")?.getBoundingClientRect();
  const x = box ? box.left + box.width / 2 : 0, y = box ? box.top + box.height / 2 : 0;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const t = (document as DocWithTransitions).startViewTransition!(() => new Promise<void>(done => {
    arrived = done;
    // A route that takes too long to arrive should not hold the page frozen: let the switch go through as is.
    setTimeout(() => { if (arrived === done) { arrived = null; done(); } }, 2500);
    change();
  }));
  t.ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 700, easing: "cubic-bezier(0.65, 0, 0.35, 1)", pseudoElement: "::view-transition-new(root)" },
    );
  }).catch(() => {});
}

/**
 * Navigates to href. When that crosses between the floor and the Developer area, it does so behind the circle
 * reveal and returns true; otherwise it returns false and leaves the navigation to the caller (the Link).
 */
export function revealTo(href: string, from: string, navigate: (href: string) => void): boolean {
  if (!crosses(from, href) || !canReveal()) return false;
  reveal(() => navigate(href));
  return true;
}

/** Called by ConsoleShell on every route: the reveal can start once the new theme is on the page. */
export function themeArrived(path: string) {
  shownPath = path;
  const done = arrived;
  arrived = null;
  done?.();
}

/** Marks the popstate this module sends on, so the listener lets it through. */
const RESENT = Symbol("rtm-reveal-resent");

if (typeof window !== "undefined") {
  // Back and forward. A capture listener on window runs before the router's own listener, so it can stop the event,
  // let the reveal capture the page that is still showing, then send the same event on to the router.
  window.addEventListener("popstate", e => {
    if ((e as PopStateEvent & { [RESENT]?: true })[RESENT]) return;
    if (!shownPath || !crosses(shownPath, location.pathname) || !canReveal()) return;
    e.stopImmediatePropagation();
    const state = e.state;
    reveal(() => {
      const again = new PopStateEvent("popstate", { state }) as PopStateEvent & { [RESENT]?: true };
      again[RESENT] = true;
      window.dispatchEvent(again);
    });
  }, { capture: true });
}
