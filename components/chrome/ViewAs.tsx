"use client";

import { useEffect, useState } from "react";
import { ROLES } from "@/lib/engine/rules";
import { api, attempt } from "@/lib/client/api";
import { useConsole } from "@/lib/client/store";
import type { AgentState, Role } from "@/lib/types";
import { Select, type SelectOption } from "@/components/ui/Select";
import { PersonSearch } from "./PersonSearch";

const ROLE_OPTIONS: SelectOption<Role>[] = ROLES.map(([value, label]) => ({ value, label }));

/**
 * "View as": a role, and for an agent, lead or manager the person, to view the console as. The server sends the people
 * directory only to developers (cgsone's rtmdevs group), so for everyone else this renders nothing.
 */
export function ViewAs() {
  const view = useConsole(s => s.view);
  const people = useConsole(s => s.people);
  // Agent states for the person box: everyone's while its list is open, and the chosen agent's own from the live stream.
  const asAgent = view?.role === "agent";
  const [picking, setPicking] = useState(false);
  const [floorStates, setFloorStates] = useState<Record<string, AgentState> | null>(null);
  const ownState = useConsole(s => (s.view?.role === "agent" ? s.agents.find(a => a.uid === s.view?.who)?.state : undefined));
  useEffect(() => {
    if (!asAgent || !picking) return;
    let live = true;
    const load = () => void api.peopleStates().then(r => { if (live) setFloorStates(r.states); }).catch(() => {});
    load();
    const timer = setInterval(load, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [asAgent, picking]);
  if (!people || !view) return null;
  const states = !asAgent ? null : view.who && ownState ? { ...floorStates, [view.who]: ownState } : floorStates;
  const groups = view.role === "agent" ? people.agentsByTeam.map(g => ({ label: g.team, items: g.agents }))
    : view.role === "tl" ? [{ label: "Team Leads", items: people.tls }]
    : view.role === "mgr" ? [{ label: "Managers", items: people.mgrs }]
    : [];
  return (
    // Its pieces sit straight in the context bar's one line (display: contents): the role list keeps its width, the person
    // picker narrows rather than wrapping, and the label shows on large screens only.
    <div className="contents">
      <span className="hidden shrink-0 text-[13px] font-semibold text-muted lg:inline">View as</span>
      <Select
        value={view.role} onChange={role => void attempt(api.setView(role, null))} options={ROLE_OPTIONS} aria-label="View as role"
        className="h-8 shrink-0 rounded-8 border border-purple bg-white px-3 text-[13px] font-semibold text-purple-900"
      />
      {groups.length > 0 && (
        <div className="min-w-[120px] shrink basis-[300px]">
          <PersonSearch
            value={view.who ?? ""} aria-label="Person" groups={groups} states={states} onOpenChange={setPicking}
            onChange={who => void attempt(api.setView(view.role, who))}
          />
        </div>
      )}
    </div>
  );
}
