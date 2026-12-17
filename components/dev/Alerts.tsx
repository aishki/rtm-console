"use client";

import { SWITCHES, useSwitches } from "@/components/chrome/DevBar";
import { sampleFor } from "@/lib/client/sampleAlerts";
import { useConsole } from "@/lib/client/store";
import type { Role } from "@/lib/types";
import { C, Card, DevButton, NotYet } from "./ui";

const TRIES: { role: Role; label: string; what: string }[] = [
  { role: "agent", label: "Agent nudge", what: "The pop-up an agent gets on their first strike." },
  { role: "tl", label: "Leader alert", what: "The call-out a Team Lead gets on strike 2." },
  { role: "mgr", label: "Ops escalation", what: "The escalation a Manager gets on strike 3, with its incident." },
  { role: "admin", label: "Queue call-out", what: "The critical queue call-out an Admin gets." },
];

/** This browser's notification switches, and sample pop-ups to check how they look. Nothing here is logged or sent to anyone. */
export function Alerts() {
  const { isOn, change } = useSwitches();
  const ready = useConsole(s => s.status === "ready" && s.rules.length > 0);

  const tryOne = (role: Role) => {
    const s = useConsole.getState();
    const sample = sampleFor(role, { viewerName: s.viewerName, agents: s.agents, rules: s.rules });
    if (sample.type === "nudge") s.setNudge(sample.nudge);
    else s.toast(sample.kind, sample.title, sample.body);
  };

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[28px] font-semibold tracking-[-0.02em]">Alerts &amp; testing</h1>
        <p className="m-0 max-w-[720px] text-sm leading-normal text-[#8d84a6]">What reaches you in this browser, and samples of what each role sees. Samples stay on your screen: nothing is logged or sent.</p>
      </div>
      <div className="flex flex-wrap items-stretch gap-3.5">
        <Card title="Notifications in this browser" sub="for you only" className="flex-[1_1_380px]">
          <div className="flex flex-col">
            {SWITCHES.map(sw => {
              const on = isOn(sw.key);
              return (
                <div key={sw.key} className="flex items-center gap-4 border-b border-[#1b1330] py-3 last:border-b-0">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-medium text-[#ece8f6]">{sw.label}</span>
                    <span className="text-[13px] leading-normal text-[#8d84a6]">{sw.hint}</span>
                  </div>
                  <button
                    type="button" role="switch" aria-checked={on} aria-label={sw.label} onClick={() => void change(sw.key, !on)}
                    className={`relative h-5 w-9 shrink-0 rounded-pill transition-colors duration-200 ${on ? "bg-[#3ee0c6]" : "bg-[#2a2045]"}`}
                  >
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-[left] duration-200 ${on ? "left-[18px]" : "left-0.5"}`} />
                  </button>
                </div>
              );
            })}
          </div>
        </Card>
        <Card title="Try a pop-up" sub="shown only to you" className="flex-[1_1_380px]">
          <div className="flex flex-col gap-1.5">
            {TRIES.map(t => (
              <div key={t.role} className="flex min-h-12 items-center gap-3 rounded-[10px] bg-[#1a1230] px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm text-[#ece8f6]">{t.label}</span>
                  <span className="text-xs text-[#8d84a6]">{t.what}</span>
                </div>
                <DevButton disabled={!ready} onClick={() => tryOne(t.role)}>Show</DevButton>
              </div>
            ))}
          </div>
          {!ready && <span className="text-xs" style={{ color: C.amber }}>The floor is still loading.</span>}
        </Card>
      </div>
      <Card title="Developer alerts" sub="sent to rtmdevs">
        <NotYet item="Backlog item 39 · open point (d)">
          A warning to every developer when more than 20,000 call-outs are open or a database write is dropped. Which events, and how they reach you, is still to be decided.
        </NotYet>
      </Card>
    </>
  );
}
