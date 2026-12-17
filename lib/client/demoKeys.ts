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

/** What a presenter can do: show a sample pop-up, move the cue agent to their next strike, or pick a fresh cue agent. */
export type DemoAction = "sample" | "next" | "reset";
/** Who may do what: `dev` a developer (rtmdevs), `cue` on the demo floor with the right to move the cue agent. */
export interface DemoRights { dev: boolean; cue: boolean }

/** The action a key stands for, or null (see useDemoKeys). */
export function keyAction(key: string, { dev, cue }: DemoRights): DemoAction | null {
  if (key === "1" && dev) return "sample";
  if (!cue) return null;
  return key === "0" ? "reset" : key === "1" || key === "2" || key === "3" ? "next" : null;
}

const CONTROLS: Record<DemoAction, { label: string; hint: string }> = {
  sample: { label: "Sample pop-up", hint: "Show the pop-up the role being viewed gets. Nothing is logged." },
  next: { label: "Next strike", hint: "Move the cue agent to their next Overbreak strike." },
  reset: { label: "New cue agent", hint: "Pick a fresh cue agent, with no strikes yet." },
};

/** The demo floor's buttons, for touch screens with no keyboard: the same actions as the keys, with the keys that do each. None off the demo floor. */
export function demoControls(rights: DemoRights): { action: DemoAction; label: string; hint: string; keys: string }[] {
  if (!rights.cue) return [];
  const keysFor = (a: DemoAction) => ["1", "2", "3", "0"].filter(k => keyAction(k, rights) === a);
  return (["sample", "next", "reset"] as const).flatMap(action => {
    const keys = keysFor(action);
    if (keys.length === 0) return [];
    const words = keys.length === 1 ? keys[0] : `${keys.slice(0, -1).join(", ")} or ${keys.at(-1)}`;
    return [{ action, ...CONTROLS[action], keys: words }];
  });
}

/** Does what a demo key or button stands for. */
export function runDemo(action: DemoAction): void {
  if (action === "sample") showSample();
  else void attempt(api.demoCue(action));
}

/** The demo controls this person has now. */
export function useDemoRights(): DemoRights {
  const dev = useConsole(s => s.me?.dev ?? false);
  const cue = useConsole(s => s.feed === "demo" && s.canCue);
  return { dev, cue };
}

/**
 * The presenter's keys (the dev bar has the same as buttons on the demo floor).
 * - 1, for developers (rtmdevs) on any floor: a sample of the pop-up the role being viewed gets (an agent's nudge, a Team
 *   Lead's call-out, a Manager's escalation, an Admin's or Senior Leader's queue call-out). Nothing is logged.
 * - On the demo floor (Admin, or a developer in any view): 2 or 3 moves the cue agent to their next Overbreak strike
 *   (nudge, team lead, operations and an incident); 0 picks a fresh cue agent. In an agent's view the cue agent is the
 *   agent on screen.
 * Off while typing and with a modifier key held.
 */
export function useDemoKeys(): void {
  const { dev, cue } = useDemoRights();
  useEffect(() => {
    if (!dev && !cue) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest(TYPING)) return;
      const action = keyAction(e.key, { dev, cue });
      if (!action) return;
      e.preventDefault();
      runDemo(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dev, cue]);
}
