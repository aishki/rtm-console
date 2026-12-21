"use client";

import { type RefObject, useCallback, useRef } from "react";

/** Eased in and out, like the fold panels and select menus. */
export const FADE_EASE = "cubic-bezier(0.65, 0, 0.35, 1)";

/**
 * Shutting a menu that is only in the page while open: `shut` fades the menu (the first role="menu" or "listbox" in
 * `box`) up and out, then calls `setOpen(false)`. `reopen` stops a fade under way (opened again mid-fade), and `fading`
 * says whether one is. Reduce motion closes at once.
 */
export function useFadeShut(box: RefObject<HTMLElement | null>, setOpen: (open: boolean) => void) {
  const fade = useRef<Animation | null>(null);
  const shut = useCallback(() => {
    const close = () => setOpen(false);
    const el = box.current?.querySelector<HTMLElement>('[role="menu"], [role="listbox"]');
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) { close(); return; }
    if (fade.current) return;
    const a = el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-4px) scale(0.98)" }], { duration: 140, easing: FADE_EASE, fill: "forwards" });
    fade.current = a;
    a.onfinish = () => { fade.current = null; close(); };
  }, [box, setOpen]);
  const reopen = useCallback(() => { fade.current?.cancel(); fade.current = null; }, []);
  const fading = () => fade.current !== null;
  return { shut, reopen, fading };
}
