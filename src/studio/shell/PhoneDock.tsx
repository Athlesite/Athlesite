"use client";

/**
 * The phone dock: My page, Design, and the athlete's own cover (which is Preview).
 * design-v1.10 (`studio-v1/src/studio/app.js`, the dock block): one pill marks the tab, carried by an exact spring;
 * the cover is the public cover as a visitor would see it.
 *
 * The shell mounts this only while a draft is shown on a phone, and under a key that changes with the draft load and the
 * identity epoch, so nothing here (the thumbnail, the pill, which tab was last) is ever carried from one account to the next.
 * The thumbnail is drawn by `renderPublicStudioCard` alone: never the editing card, which carries what only the athlete sees.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";


import { aimPill, pill, pillSettled, pillTransforms, restPill, stepPill, type DockTab } from "@/studio/shell/dock-logic";
import { CoverArt, coverFontsHref, publicCoverHtml } from "@/studio/shell/cover-art";
import type { Profile } from "@/lib/studio-render/sections";

const ART_DELAY_MS = 250;

export { publicCoverHtml };

const nameOf = (profile: Profile) => {
  const data = profile.data as Record<string, unknown>;
  return [data.firstName, data.lastName].filter((part): part is string => typeof part === "string" && part.trim() !== "").join(" ").trim();
};

function DockCover({ profile, fonts }: { profile: Profile; fonts: "fallback" | "google" }) {
  const [html, setHtml] = useState(() => publicCoverHtml(profile));
  // Typing redraws the thumbnail after a pause, not on every key.
  useEffect(() => {
    const timer = setTimeout(() => setHtml(publicCoverHtml(profile)), ART_DELAY_MS);
    return () => clearTimeout(timer);
  }, [profile]);
  return <CoverArt html={html} className="dock-me-art" fontsHref={coverFontsHref(profile, fonts)} />;
}

export type PhoneDockProps = {
  tab: DockTab;
  /** False while the dock is tucked, typing, or stepped aside for a section's editor: it cannot be reached by touch or keyboard. */
  inReach: boolean;
  tucked: boolean;
  /** A field is being edited (the on-screen keyboard is up): the dock is out of the way, with no handle either. */
  typing: boolean;
  /** True when a section's editor is open (the dock has stepped aside and no handle is offered either). */
  away: boolean;
  /** Calm, Off and reduced motion: everything just changes. */
  still: boolean;
  profile: Profile;
  fonts: "fallback" | "google";
  onPick: (tab: DockTab, from: HTMLElement | null) => void;
  /** The handle that brings a tucked dock back. */
  onShow: () => void;
  /** Counts up whenever the focus should land on the current tab (after the handle, or after Escape from Preview). */
  focusRequest: number;
};

export function PhoneDock({ tab, inReach, tucked, typing, away, still, profile, fonts, onPick, onShow, focusRequest }: PhoneDockProps) {
  const nav = useRef<HTMLElement>(null);
  const peek = useRef<HTMLButtonElement>(null);
  const pieces = useRef<{ spring: HTMLElement; left: HTMLElement; mid: HTMLElement; right: HTMLElement } | null>(null);
  const state = useRef({ pill: pill(), raf: 0, last: 0, active: false, placed: false });

  const paint = useCallback(() => {
    const p = pieces.current;
    if (!p) return;
    const t = pillTransforms(state.current.pill);
    p.spring.style.transform = t.spring; p.left.style.transform = t.left; p.right.style.transform = t.right; p.mid.style.transform = t.middle;
  }, []);
  const stop = useCallback(() => { const s = state.current; s.active = false; if (s.raf) cancelAnimationFrame(s.raf); s.raf = 0; }, []);
  const tick = useCallback((t: number) => {
    const s = state.current;
    s.raf = 0;
    if (!s.active) return;
    stepPill(s.pill, Math.max(0, (t - s.last) / 1000));
    s.last = Math.max(t, s.last);
    if (pillSettled(s.pill)) { restPill(s.pill); stop(); paint(); return; }
    paint();
    s.raf = requestAnimationFrame(tick);
  }, [paint, stop]);
  /** Aims the pill at the marked tab: carried by the spring, or just placed (first time, still motion, no layout yet). */
  const aim = useCallback((instant: boolean) => {
    const el = nav.current;
    const button = el?.querySelector<HTMLElement>(`[data-tab="${tab}"]`);
    if (!button) return;
    const s = state.current;
    aimPill(s.pill, button);
    const now = performance.now();
    if (s.active) stepPill(s.pill, Math.max(0, (now - s.last) / 1000)); // a second tap turns it round mid-flight, with its momentum
    if (instant || still || !button.offsetWidth || typeof requestAnimationFrame !== "function") { restPill(s.pill); stop(); paint(); return; }
    s.active = true; s.last = now;
    if (!s.raf) s.raf = requestAnimationFrame(tick);
  }, [tab, still, paint, stop, tick]);

  useLayoutEffect(() => {
    const el = nav.current;
    if (!el) return;
    const [springEl] = [el.querySelector<HTMLElement>(".dock-spring")];
    const parts = springEl ? Array.from(springEl.children) as HTMLElement[] : [];
    pieces.current = springEl && parts.length === 3 ? { spring: springEl, left: parts[0], mid: parts[1], right: parts[2] } : null;
    const first = !state.current.placed;
    state.current.placed = true;
    aim(first);
  }, [aim]);
  // The dock's own size changes with the font and the screen: the pill is placed again, not carried. A ResizeObserver reports
  // once as soon as it starts watching, and only a real change of width counts, or every tab change would snap the pill into
  // place instead of letting the spring carry it. The observer is made once and reads the latest `aim`.
  const aimRef = useRef(aim);
  useLayoutEffect(() => { aimRef.current = aim; });
  useEffect(() => {
    const el = nav.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = -1;
    const watch = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? el.offsetWidth);
      if (width === -1) { width = next; return; }
      if (next === width) return;
      width = next;
      aimRef.current(true);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useEffect(() => () => stop(), [stop]);

  // The focus follows a request only once the dock can take it (a tucked dock is inert until it is shown).
  const handled = useRef(0);
  useEffect(() => {
    if (focusRequest === handled.current || !inReach) return;
    handled.current = focusRequest;
    nav.current?.querySelector<HTMLElement>(`[data-tab="${tab}"]`)?.focus({ preventScroll: true });
  }, [focusRequest, inReach, tab]);

  const name = nameOf(profile);
  const button = (id: DockTab, label: string) => (
    <button type="button" className="dock-word" data-tab={id} aria-current={tab === id ? "page" : undefined} onClick={(e) => onPick(id, e.currentTarget)}>{label}</button>
  );
  return (
    <>
      <nav className={"dock" + (tucked || typing ? " is-tucked" : "") + (away ? " is-away" : "") + (still ? " is-still" : "")} aria-label="Studio" ref={nav} inert={!inReach} data-testid="phone-dock">
        <span className="dock-spring" aria-hidden="true"><i /><b /><i /></span>
        {button("page", "My page")}
        {button("design", "Design")}
        <button type="button" className="dock-me" data-tab="preview" aria-current={tab === "preview" ? "page" : undefined} aria-label={`Preview your page${name ? `, ${name}` : ""}`} onClick={(e) => onPick("preview", e.currentTarget)}>
          <DockCover profile={profile} fonts={fonts} />
        </button>
      </nav>
      {/* A tucked dock leaves the tab order, so a way back is always there: scrolling up, or this handle. */}
      {tucked && !typing && !away ? <button type="button" className="dock-peek" ref={peek} aria-label="Show the Studio menu" data-testid="dock-peek" onClick={onShow}><span aria-hidden="true" /></button> : null}
    </>
  );
}
