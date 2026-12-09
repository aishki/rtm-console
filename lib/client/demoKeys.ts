"use client";

import { useEffect } from "react";
import { api, attempt } from "./api";
import { sampleFor } from "./sampleAlerts";
import { useConsole } from "./store";

/** Typing in one of these never fires a key. */
const TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true']";

/** Shows the sample pop-up for the role being viewed (sampleAlerts.ts). Only in the browser: nothing is logged. */
function showSample(): void {
  const s = useConsole.getState();
  if (s.status !== "ready" || !s.view || s.rules.length === 0) return;
  const sample = sampleFor(s.view.role, { viewerName: s.viewerName, agents: s.agents, rules: s.rules });
  if (sample.type === "nudge") s.setNudge(sample.nudge);
  else s.toast(sample.kind, sample.title, sample.body);
}

/**
 * The presenter's keys.
 * - 1, for developers (rtmdevs) on any floor: a sample of the pop-up the role being viewed gets (an agent's nudge, a Team
 *   Lead's call-out, a Manager's escalation, an Admin's or Senior Leader's queue call-out). Nothing is logged.
 * - On the demo floor (Admin, or a developer in any view): 2 or 3 moves the cue agent to their next Overbreak strike
 *   (nudge, team lead, operations and an incident); 0 picks a fresh cue agent. In an agent's view the cue agent is the
 *   agent on screen.
 * Off while typing and with a modifier key held.
 */
export function useDemoKeys(): void {
  const dev = useConsole(s => s.me?.dev ?? false);
  const cue = useConsole(s => s.feed === "demo" && s.canCue);
  useEffect(() => {
    if (!dev && !cue) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest(TYPING)) return;
      if (e.key === "1" && dev) {
        e.preventDefault();
        showSample();
        return;
      }
      const action = !cue ? null : e.key === "0" ? "reset" : e.key === "1" || e.key === "2" || e.key === "3" ? "next" : null;
      if (!action) return;
      e.preventDefault();
      void attempt(api.demoCue(action));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dev, cue]);
}
