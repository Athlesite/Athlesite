"use client";

/**
 * The hooks behind the phone dock. Every listener added here is removed when its effect ends;
 * nothing polls (Willy's reference re-hooks the page frames on a timer; here the page reports its scroll through the
 * bridge the preview already has).
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { TUCK, tuckRun, tuckStep, type TuckRun } from "@/studio/shell/dock-logic";

/** A media query as the dock needs it: its answer now, and a way to hear it change. Tests supply their own. */
export type Media = { matches: () => boolean; subscribe: (onChange: () => void) => () => void };
export type MediaSource = (query: string) => Media;

export const browserMedia: MediaSource = (query) => ({
  matches: () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  subscribe: (onChange) => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
    const list = window.matchMedia(query);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  },
});

/** Whether a media query matches, kept in step as it changes. False where there is no browser (the server render, a bare test). */
export function useMedia(query: string, source: MediaSource = browserMedia): boolean {
  // One Media per query and source, so React sees a stable subscribe function.
  const m = useMemo(() => source(query), [query, source]);
  return useSyncExternalStore(m.subscribe, m.matches, () => false);
}

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export type DockTuck = {
  /** Tucked away while the athlete scrolls down. A tucked dock is not in the tab order; the handle and scrolling up bring it back. */
  tucked: boolean;
  /** A field is being typed in: the on-screen keyboard is up, and the dock stays out of the way of what is being edited. */
  typing: boolean;
  show: () => void;
  /** A screen switch moves things for a moment; that is not scrolling. */
  settle: (ms?: number) => void;
  /** The page (Preview) reported a touch, wheel or key inside its frame, which the Studio cannot see itself. */
  touched: () => void;
  /** The page (Preview) reported its scroll position. */
  pageScrolled: (y: number) => void;
};

/** Whether focus came by keyboard. Where the browser cannot say, it is taken that it did: the dock then stays. */
function keyboardFocus(el: Element): boolean {
  try { return el.matches(":focus-visible"); } catch { return true; }
}

/**
 * Tuck state for the dock: scrolling the tools or the page down tucks it, scrolling up or reaching the top brings it
 * back, and a field being edited hides it. `resetKey` is the draft's identity: it returns everything to its start.
 */
export function useDockTuck(options: { enabled: boolean; root: RefObject<HTMLElement | null>; resetKey: string }): DockTuck {
  const { enabled, root, resetKey } = options;
  // The tuck state belongs to one draft identity: under another key it is simply not there (it starts afresh), with no effect to reset it.
  const stateKey = `${resetKey}|${enabled}`;
  const [held, setHeld] = useState({ key: stateKey, tucked: false, typing: false });
  const now = held.key === stateKey ? held : { key: stateKey, tucked: false, typing: false };
  const { tucked, typing } = now;
  const setTucked = useCallback((value: boolean) => setHeld((h) => ({ ...(h.key === stateKey ? h : { key: stateKey, tucked: false, typing: false }), tucked: value })), [stateKey]);
  const setTyping = useCallback((value: boolean) => setHeld((h) => ({ ...(h.key === stateKey ? h : { key: stateKey, tucked: false, typing: false }), typing: value })), [stateKey]);
  const clock = useRef({ lastInput: 0, settleUntil: 0 });
  const panelRun = useRef<TuckRun>(tuckRun());
  const pageRun = useRef<TuckRun>(tuckRun());
  useEffect(() => { panelRun.current = tuckRun(); pageRun.current = tuckRun(); }, [stateKey]);

  const apply = useCallback((action: "tuck" | "show" | null) => {
    if (action === "show") setTucked(false);
    else if (action === "tuck") {
      // A dock that holds the KEYBOARD's focus does not slip away from under it. After a tap the button keeps focus too,
      // and then the dock stayed over the page's last links (design-v1.11).
      const focused = root.current?.querySelector(".dock")?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
      if (focused && keyboardFocus(focused)) return;
      setTucked(true);
    }
  }, [root, setTucked]);

  useEffect(() => {
    if (!enabled) return;
    const touched = () => { clock.current.lastInput = Date.now(); };
    const events = ["pointerdown", "touchmove", "wheel", "keydown"] as const;
    for (const name of events) window.addEventListener(name, touched, { passive: true, capture: true });
    const panel = root.current?.querySelector<HTMLElement>("#panel") ?? null;
    const onScroll = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target || typeof target.scrollTop !== "number") return;
      const next = tuckStep(panelRun.current, target.scrollTop, { now: Date.now(), ...clock.current });
      panelRun.current = next.state;
      apply(next.action);
    };
    const onFocusIn = (event: FocusEvent) => { if (isTyping(event.target)) setTyping(true); };
    const onFocusOut = (event: FocusEvent) => { if (isTyping(event.target)) setTyping(false); };
    panel?.addEventListener("scroll", onScroll, { passive: true, capture: true });
    panel?.addEventListener("focusin", onFocusIn);
    panel?.addEventListener("focusout", onFocusOut);
    return () => {
      for (const name of events) window.removeEventListener(name, touched, { capture: true });
      panel?.removeEventListener("scroll", onScroll, { capture: true });
      panel?.removeEventListener("focusin", onFocusIn);
      panel?.removeEventListener("focusout", onFocusOut);
    };
  }, [enabled, root, apply, resetKey, setTyping]);

  const show = useCallback(() => { setTucked(false); }, [setTucked]);
  const touched = useCallback(() => { clock.current.lastInput = Date.now(); }, []);
  const settle = useCallback((ms = 900) => { clock.current.settleUntil = Date.now() + ms; }, []);
  const pageScrolled = useCallback((y: number) => {
    // The page sits in a frame the Studio cannot listen inside, so the bridge's scroll report is the only signal: it counts when
    // the athlete has just touched the screen, as for the tools.
    const next = tuckStep(pageRun.current, y, { now: Date.now(), ...clock.current });
    pageRun.current = next.state;
    apply(next.action);
  }, [apply]);
  return { tucked, typing, show, settle, touched, pageScrolled };
}

export { TUCK };
