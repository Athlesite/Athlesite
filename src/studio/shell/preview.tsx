"use client";

/**
 * The preview: the athlete's page in a sandboxed frame.
 *
 * Willy's `preview.js` renders into two same-origin iframes and crossfades them, restoring the
 * scroll position. Here the page comes from the server (the lab's or the app's render route, same approved
 * renderer) and is shown in ONE frame with `sandbox="allow-scripts"` and no same-origin, so the
 * parent cannot read the frame and the frame cannot touch the parent. What crosses is a bridge
 * message (see `preview-document.ts`): the scroll position (so a rebuilt page returns to the same
 * place) and, in edit mode, which section or field was clicked. Every message is checked here:
 * it must come from this frame's window, and has a fixed shape. Not ported: the crossfade, the
 * in-place recolor, the scroll thumb (U3).
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Device, View } from "@/studio/shell/model";
import type { Place } from "@/studio/shell/restored";
import { SANDBOX } from "@/studio/sandbox";
import { PICK_SECTIONS, hasField } from "@/studio/shell/pick";
import { substitutePhoto } from "@/studio/shell/photo-preview";
import type { Profile } from "@/lib/studio-render/sections";

export const DESKTOP_WIDTH = 1440;
export const PHONE = { width: 390, height: 844, bezel: 12.5 } as const;
export const RENDER_DEBOUNCE_MS = 320;

export type BridgeMessage = { kind: "scroll"; y: number } | { kind: "ready" } | { kind: "input" } | { kind: "restored"; found: boolean } | { kind: "pick"; section: string | null; field: string | null };

const exactKeys = (value: Record<string, unknown>, keys: string[]) => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(value, k));
};

/**
 * A message from the frame, or null. It must come from this frame's own window and have EXACTLY the
 * bridge's shape: no extra properties, and a pick names a section and a field the renderer really
 * emits (pick.ts), each or null. A message with any member malformed is dropped whole, not repaired.
 */
export function acceptBridgeMessage(event: { source: unknown; data: unknown }, frame: unknown): BridgeMessage | null {
  if (!frame || event.source !== frame) return null;
  const data = event.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const message = data as Record<string, unknown>;
  if (message.studio === "ready") return exactKeys(message, ["studio"]) ? { kind: "ready" } : null;
  if (message.studio === "input") return exactKeys(message, ["studio"]) ? { kind: "input" } : null;
  if (message.studio === "restored") return exactKeys(message, ["studio", "found"]) && typeof message.found === "boolean" ? { kind: "restored", found: message.found } : null;
  if (message.studio === "scroll") {
    const y = message.y;
    return exactKeys(message, ["studio", "y"]) && typeof y === "number" && Number.isFinite(y) ? { kind: "scroll", y: Math.min(Math.max(Math.round(y), 0), 1_000_000) } : null;
  }
  if (message.studio === "pick") {
    if (!exactKeys(message, ["studio", "section", "field"])) return null;
    const { section, field } = message;
    const sectionOk = section === null || (typeof section === "string" && PICK_SECTIONS.has(section));
    const fieldOk = field === null || hasField(field);
    if (!sectionOk || !fieldOk || (section === null && field === null)) return null;
    return { kind: "pick", section: section as string | null, field: field as string | null };
  }
  return null;
}

export type PreviewState = {
  srcDoc: string | null;
  status: "loading" | "ready" | "error";
  problem: string | null;
  /** The view this page was built for. A page is only ever shown for the view it was built for. */
  view: View;
  /** Whose page it was built from (draft load, identity epoch, athlete). A page is never shown for another. */
  identity: string;
};

const PROBLEMS: Record<string, string> = {
  "too-large": "The page is too large to preview.",
  "too-deep": "The page data is nested too deeply to preview.",
  "too-complex": "The page data is too complex to preview.",
  "not-json": "The preview could not read the page data.",
  "wrong-shape": "The preview could not read the page data.",
  "signed-out": "Your page can’t be drawn while you’re signed out.",
};

export type RenderFn = (profile: Profile, query: string, signal: AbortSignal) => Promise<{ srcDoc: string } | { error: string }>;

/** Asks a render route for the page. `token`: who is asking, for a route that wants to know (the app's). */
export const renderAt = (route: string, token?: () => Promise<string | null>): RenderFn => async (profile, query, signal) => {
  const bearer = token ? await token() : null;
  if (token && !bearer) return { error: "signed-out" };
  const response = await fetch(route + "?" + query, { method: "POST", body: JSON.stringify(profile), signal, headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) } });
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body && typeof (body as { srcDoc?: unknown }).srcDoc === "string") return { srcDoc: (body as { srcDoc: string }).srcDoc };
  const error = body && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : "render";
  return { error };
};

export const renderOverHttp: RenderFn = renderAt("/studio-lab/render");

/**
 * Renders after typing pauses, folds rapid changes into one request, and lets only the newest
 * answer through (a generation counter, as Willy's does). `playing` renders once with the opening.
 */
export function usePreview(opts: { profile: Profile; view: View; identity?: string; /** The photo's preview copy, swapped into the page when it comes back (see photo-preview.ts). */ photo?: string | null; opening: number; fonts: "fallback" | "google"; render?: RenderFn; delay?: number }): PreviewState {
  const { profile, view, identity = "", photo = null, opening, fonts, render = renderOverHttp, delay = RENDER_DEBOUNCE_MS } = opts;
  const [state, setState] = useState<PreviewState>({ srcDoc: null, status: "loading", problem: null, view, identity });
  const generation = useRef(0);
  const first = useRef(true);
  const lastOpening = useRef(opening);
  useEffect(() => {
    const mine = (generation.current += 1);
    const controller = new AbortController();
    const playing = opening !== lastOpening.current;
    lastOpening.current = opening;
    const params = new URLSearchParams({ view, fonts });
    if (playing) params.set("opening", "on");
    const run = async () => {
      try {
        const result = await render(profile, params.toString(), controller.signal);
        if (mine !== generation.current) return;
        if ("srcDoc" in result) setState({ srcDoc: photo ? substitutePhoto(result.srcDoc, photo) : result.srcDoc, status: "ready", problem: null, view, identity });
        else setState((s) => failed(s, view, identity, PROBLEMS[result.error] ?? "The preview could not be built."));
      } catch {
        if (mine === generation.current && !controller.signal.aborted) setState((s) => failed(s, view, identity, "The preview could not be built."));
      }
    };
    const wait = first.current || playing ? 0 : delay;
    first.current = false;
    const timer = setTimeout(run, wait);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [profile, view, identity, photo, opening, fonts, render, delay]);
  // A page built for another view or another athlete is never shown, not even for the frame it takes to notice:
  // this is decided while rendering, not in an effect. Visitor shows nothing until its own page is ready.
  if (state.view !== view || state.identity !== identity) return { srcDoc: null, status: "loading", problem: null, view, identity };
  return state;
}

/**
 * A render that failed. An editing page may stay up where it was built (it is the athlete's own and still true to
 * the edit view); a visitor page never does, since a stale one would claim to be what the public sees.
 */
function failed(s: PreviewState, view: View, identity: string, problem: string): PreviewState {
  const keep = view === "edit" && s.view === "edit" && s.identity === identity;
  return { srcDoc: keep ? s.srcDoc : null, status: "error", problem, view, identity };
}

export type Fit = { scale: number; width: number; height: number; fill: boolean };

/**
 * How the page sits in the canvas, as in Willy's `preview.js` (design-v1.2 and v1.3 agree): the computer
 * view is 1440 wide, scaled down to fit with a 24 px margin, at least 560 tall; the phone view is 390 x 844
 * inside its 12.5 px bezel, scaled to fit; a narrow canvas shows the phone view full size, and a computer
 * view on a small screen is the whole page at a reduced size.
 */
export function fitPage(device: Device, canvas: { width: number; height: number }, options: { fillNarrow?: boolean } = {}): Fit {
  const { width: W, height: H } = canvas;
  if (W <= 0 || H <= 0) return { scale: 1, width: DESKTOP_WIDTH, height: 900, fill: false };
  if (device === "phone") {
    // On a phone (the dock) the page simply fills the screen at its real width, as in Willy's preview.js; otherwise only a narrow canvas does.
    if (W < 520 || options.fillNarrow) return { scale: 1, width: W, height: H, fill: true };
    const scale = Math.min(1, (H - 48) / (PHONE.height + 2 * PHONE.bezel), (W - 48) / (PHONE.width + 2 * PHONE.bezel));
    return { scale, width: PHONE.width, height: PHONE.height, fill: false };
  }
  if (W < 800) {
    const scale = (W - 24) / DESKTOP_WIDTH;
    return { scale, width: DESKTOP_WIDTH, height: (H - 24) / scale, fill: false };
  }
  const scale = Math.min(1, (W - 48) / DESKTOP_WIDTH);
  return { scale, width: DESKTOP_WIDTH, height: Math.max(560, (H - 48) / scale), fill: false };
}

/** What Undo or Redo wants shown, and the page that was up when it was asked: it is shown on the page that comes after. */
export type ShowRequest = { id: number; place: Place; from: PreviewState };

export function PreviewStage({ preview, device, view, onMessage, scrollY, label, fillNarrow = false, show = null }: { show?: ShowRequest | null; preview: PreviewState; device: Device; view: View; onMessage: (message: BridgeMessage) => void; scrollY: React.MutableRefObject<number>; label: string; /** With the phone dock: the phone view fills the screen at any phone width. */ fillNarrow?: boolean }) {
  const canvas = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The request is sent once: to the next page when it loads, or, if the next render is the very same page, to this one.
  const sent = useRef(0);
  const latest = useRef({ preview, show });
  useLayoutEffect(() => { latest.current = { preview, show }; });
  const send = useCallback(() => {
    const { preview: now, show: wanted } = latest.current;
    const target = frame.current?.contentWindow;
    if (!wanted || !target || sent.current === wanted.id || now === wanted.from || now.status !== "ready") return;
    sent.current = wanted.id;
    target.postMessage({ studio: "show", ...wanted.place }, "*");
  }, []);
  useEffect(() => { if (show && preview.srcDoc === show.from.srcDoc) send(); }, [show, preview, send]);
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const target = frame.current?.contentWindow ?? null;
      const message = acceptBridgeMessage(event, target);
      if (!message) return;
      if (message.kind === "ready") {
        // The new page has loaded: send it the NEWEST scroll position, not the one from when its request began.
        // The frame has an opaque origin, so the only target is "*"; what is sent is one clamped number, and
        // the frame accepts it only from its parent window.
        target?.postMessage({ studio: "scrollTo", y: scrollY.current }, "*");
        send();
        return;
      }
      onMessage(message);
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [onMessage, scrollY, send]);

  const fit = fitPage(device, size, { fillNarrow });
  const phone = device === "phone" && !fit.fill;
  const style: React.CSSProperties = fit.fill
    ? { left: 0, top: 0, width: size.width, height: size.height }
    : {
        width: fit.width,
        height: fit.height,
        transform: `scale(${fit.scale})`,
        left: Math.round((size.width - fit.width * fit.scale) / 2),
        top: Math.round((size.height - fit.height * fit.scale) / 2),
        ["--pv-s" as string]: fit.scale,
      };
  return (
    <section className="canvas" id="canvas" aria-label={label} ref={canvas} data-device={device} data-view={view}>
      <div className="pv-anim">
        <div className={"pv-viewport" + (phone ? " is-phone" : "") + (fit.fill ? " is-fill" : "") + (device === "desktop" && size.width < 800 && size.width > 0 ? " is-shrunk" : "")} style={style}>
          {preview.srcDoc !== null && preview.view === view ? (
            <iframe
              ref={frame}
              className="pv-frame is-front"
              title="Your page"
              sandbox={SANDBOX}
              srcDoc={preview.srcDoc}
              referrerPolicy="no-referrer"
              data-device={device}
            />
          ) : null}
        </div>
      </div>
      {preview.status === "error" ? <p className="preview-problem" role="alert" style={{ position: "absolute", left: 16, bottom: 16, margin: 0, padding: "8px 12px", background: "#fff", border: "1px solid var(--danger)", borderRadius: 9, color: "var(--danger)" }}>{preview.problem}</p> : null}
      {preview.status === "loading" ? (view === "visitor"
        ? <p className="preview-wait" role="status" data-testid="visitor-wait" style={{ position: "absolute", left: 0, right: 0, top: "40%", margin: 0, textAlign: "center", color: "var(--muted, #666)" }}>Building the page visitors see…</p>
        : <p className="sr-only" role="status">Building your page…</p>) : null}
    </section>
  );
}
