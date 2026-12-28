/**
 * The phone dock's logic, with no DOM: the spring that carries the pill, the rule that tucks the dock away, and which
 * dock tab a screen belongs to. (design-v1.10, `studio-v1/src/studio/app.js`).
 *
 * The spring is Willy's: an exact damped spring, so the result is the same at 60 Hz and 120 Hz and a long frame cannot
 * overshoot. Here it is a pure function over plain numbers, so it can be tested without a browser.
 */

import type { Device, Screen, View } from "@/studio/shell/model";

/** The phone layout is exactly where Willy's stylesheet applies it: `@media (max-width: 799px)` (his `narrow()` is `innerWidth < 800`). */
export const PHONE_QUERY = "(max-width: 799px)";

export type DockTab = "page" | "design" | "preview";

/** Which tab marks the screen the athlete is on: the visitor page is Preview, Design is Design, everything else is My page. */
export function tabOf(view: View, screen: Screen): DockTab {
  if (view === "visitor") return "preview";
  return screen === "design" ? "design" : "page";
}

/**
 * design-v1.10 (`app.js` smallPick, `preview.js` small): on a phone the page is seen either as a phone shows it (filling the
 * screen) or, to check the computer layout, as the 1440px page shrunk to fit. The default is Phone. Editing always uses the
 * phone view (a quarter-size page is too small to tap); the athlete's pick applies in the visitor view.
 */
export type SmallView = "phone" | "computer";
export const SMALL_VIEWS: { id: SmallView; label: string }[] = [{ id: "phone", label: "Phone" }, { id: "computer", label: "Computer" }];

/** Which size the page is drawn at: with the dock, the phone view unless the athlete chose Computer for the visitor view; otherwise the Studio's own Desktop/Phone setting, untouched. */
export function previewDevice(input: { dock: boolean; view: View; small: SmallView; device: Device }): Device {
  if (!input.dock) return input.device;
  return input.view === "visitor" && input.small === "computer" ? "desktop" : "phone";
}

/** A section's own editor has its own Back, and the dock steps aside there (it stays in reach in Preview). */
export const isSectionScreen = (screen: Screen) => screen !== "home" && screen !== "design";

/** Whether the dock can be used at all right now: only on a phone, only while a draft is shown, and out of the way of a section editor. */
export function dockInReach(input: { phone: boolean; showing: boolean; tab: DockTab; screen: Screen; tucked: boolean; typing: boolean }): boolean {
  if (!input.phone || !input.showing) return false;
  if (input.tab !== "preview" && isSectionScreen(input.screen)) return false;
  return !input.tucked && !input.typing;
}

/* — The spring — */

export type Spring = { x: number; v: number; target: number };
export const spring = (value = 0): Spring => ({ x: value, v: 0, target: value });

/** Advances one spring over `dt` seconds exactly (stiffness `k`, damping `c`, mass 1). Underdamped: k > c²/4. */
export function evolve(st: Spring, dt: number, k: number, c: number): void {
  if (!(dt > 0)) return;
  const a = c / 2;
  const w = Math.sqrt(Math.max(1e-9, k - a * a));
  const q = st.x - st.target;
  const h = (st.v + a * q) / w;
  const z = Math.exp(-a * dt);
  const co = Math.cos(w * dt);
  const si = Math.sin(w * dt);
  st.x = st.target + z * (q * co + h * si);
  st.v = z * ((w * h - a * q) * co - (w * q + a * h) * si);
}

/** The pill's two springs: where its centre is, and how wide it is. Willy's constants. */
export const PILL = { center: { k: 515, c: 30 }, width: { k: 500, c: 33 }, radius: 23, minWidth: 46, maxSpeed: 1430 } as const;

export type Pill = { center: Spring; width: Spring };
export const pill = (): Pill => ({ center: spring(), width: spring() });

export function stepPill(p: Pill, dt: number): void {
  evolve(p.center, dt, PILL.center.k, PILL.center.c);
  evolve(p.width, dt, PILL.width.k, PILL.width.c);
}

export const pillSettled = (p: Pill): boolean => [p.center, p.width].every((s) => Math.abs(s.x - s.target) < 0.06 && Math.abs(s.v) < 1);

/** Snaps both springs to their targets (motion off, or the first placement). */
export function restPill(p: Pill): void {
  for (const s of [p.center, p.width]) { s.x = s.target; s.v = 0; }
}

/** Aims the pill at a button: its centre and width. */
export function aimPill(p: Pill, button: { offsetLeft: number; offsetWidth: number }): void {
  p.center.target = button.offsetLeft + button.offsetWidth / 2;
  p.width.target = button.offsetWidth;
}

/** The three pieces of the pill (two round ends and a 1px middle that scales), as CSS transforms. It stretches along its path and thins a little. */
export function pillTransforms(p: Pill): { spring: string; left: string; right: string; middle: string } {
  const speed = Math.min(1, Math.abs(p.center.v) / PILL.maxSpeed);
  const r = PILL.radius;
  const wd = Math.max(PILL.minWidth, p.width.x);
  const half = wd / 2 - r;
  return {
    spring: `translate3d(${p.center.x.toFixed(2)}px,0,0) scale(${(1 + 0.2 * speed).toFixed(3)},${(1 - 0.12 * speed).toFixed(3)})`,
    left: `translateX(${(-half - r).toFixed(2)}px)`,
    right: `translateX(${(half - r).toFixed(2)}px)`,
    middle: `translateX(${(-half).toFixed(2)}px) scaleX(${Math.max(0.001, 2 * half).toFixed(2)})`,
  };
}

/* — Tucking away while the athlete scrolls down — */

export type TuckRun = { run: number; prev: number };
export const tuckRun = (y = 0): TuckRun => ({ run: 0, prev: y });

export const TUCK = { down: 8, up: -5, minY: 18, inputWindowMs: 1200 } as const;

/**
 * One scroll position. Returns what to do (tuck, show, or nothing) and the next run. Only the athlete's own scrolling
 * counts: a scroll with no recent touch, key or wheel (a page that rebuilds or restores its place), or inside the moment
 * after a switch, is not scrolling at all (a short page then had no way back in v1.9).
 */
export function tuckStep(state: TuckRun, y: number, context: { now: number; lastInput: number; settleUntil: number }): { state: TuckRun; action: "tuck" | "show" | null } {
  const d = y - state.prev;
  if (!d) return { state, action: null };
  if (context.now - context.lastInput > TUCK.inputWindowMs || context.now < context.settleUntil) return { state: { run: 0, prev: y }, action: null };
  let run = Math.sign(d) !== Math.sign(state.run) ? 0 : state.run;
  run += d;
  if (run > TUCK.down && y > TUCK.minY) return { state: { run: 0, prev: y }, action: "tuck" };
  if (run < TUCK.up || y <= 0) return { state: { run: 0, prev: y }, action: "show" };
  return { state: { run, prev: y }, action: null };
}
