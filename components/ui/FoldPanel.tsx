"use client";

import { type ReactNode, useId, useState } from "react";

/**
 * A panel whose head opens and closes its body: a click anywhere on the head, or the chevron button in its corner (Enter or
 * Space), toggles it, and the body slides shut. Open to start unless `defaultOpen` is false.
 * `actions` (a search box, say) sit right after the title; typing or clicking in them does not fold the panel.
 * Give `children` as a function to keep part of the body when folded: it gets `open` and returns the body for either state.
 */
export function FoldPanel({ title, sub, actions, defaultOpen = true, className = "", children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; defaultOpen?: boolean; className?: string; children: ReactNode | ((open: boolean) => ReactNode) }) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`panel overflow-hidden ${className}`}>
      {/* Title, its count, then the actions right beside it, and the chevron in the corner. A click anywhere on the head
          folds the panel, except in the actions. Hovered, the head fades to the tint; it always draws the panel's outline itself, over the panel's own, so the tint never hides it and nothing blinks. Folding, the head's bottom outline waits for the body to finish closing (400ms); the chevron is the button keyboards and screen readers use. */}
      <div
        data-fold-head
        onClick={e => { if (!(e.target as HTMLElement).closest("[data-fold-actions]")) setOpen(o => !o); }}
        className={`flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-3.5 hover:bg-tint ${open ? "rounded-t-[20px] border-[var(--border-card)] shadow-[var(--ring-card-head)] [transition:background-color_200ms_ease]" : "rounded-[20px] border-transparent shadow-[var(--ring-card)] [transition:background-color_200ms_ease,border-color_0s_400ms,box-shadow_0s_400ms,border-radius_0s_400ms]"}`}
      >
        <h2 className="panel-title m-0">{title}</h2>
        {sub !== undefined && <span className="panel-sub">{sub}</span>}
        {actions && <div data-fold-actions className="ml-8 flex cursor-auto items-center gap-2">{actions}</div>}
        <button
          type="button" aria-expanded={open} aria-controls={id} aria-label={open ? "Fold" : "Open"}
          onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
          className="ml-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-pill border-0 bg-transparent text-purple outline-none transition-colors duration-200 ease-standard hover:bg-white focus-visible:shadow-[0_0_0_2px_var(--purple)]"
        >
          <svg width="14" height="14" viewBox="0 0 12 12" fill="none" aria-hidden="true" className={`transition-transform duration-[400ms] ease-[cubic-bezier(0.65,0,0.35,1)] motion-reduce:transition-none ${open ? "rotate-180" : ""}`}>
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {typeof children === "function" ? (
        <div id={id}>{children(open)}</div>
      ) : (
        // Height and fade together, eased in and out (like .panel-slide) so a tall list starts and settles gently.
        <div id={id} className={`grid transition-[grid-template-rows] duration-[400ms] ease-[cubic-bezier(0.65,0,0.35,1)] motion-reduce:transition-none ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} inert={!open}>
          <div className={`min-h-0 overflow-hidden transition-opacity duration-[400ms] ease-[cubic-bezier(0.65,0,0.35,1)] motion-reduce:transition-none ${open ? "opacity-100" : "opacity-0"}`}>{children}</div>
        </div>
      )}
    </div>
  );
}
