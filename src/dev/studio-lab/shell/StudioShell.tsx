"use client";

/**
 * The Studio editor shell: top bar, preview and tools panel. LOCAL DEVELOPMENT ONLY, MOCK ONLY.
 *
 * Ported from Willy's `studio.html` and `app.js` (design-v1.2): Desktop/Phone, Edit/View as
 * visitor, Play opening, Undo/Redo, the save state, the test-athlete menu. It is connected to
 * nothing: no Supabase, no sign-in, no publishing, no real draft. "Saving" is a stand-in
 * (`model.ts`) that stores nothing, and the status line says so. Fields a draft cannot hold are
 * counted as unsaved work, and leaving the page (closing the tab, or switching athlete) warns
 * while any exist. Willy owns the design of real save and error states.
 * Not ported (U3): File menu (save/open a page file), first run, Publish, photo upload, Remix,
 * the brand mark image.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { Icon, ICONS, Seg } from "@/dev/studio-lab/shell/controls";
import { canRedo, canUndo, describeSave, initialState, reduce, type Device, type View } from "@/dev/studio-lab/shell/model";
import { Panel, type Commit } from "@/dev/studio-lab/shell/panel";
import { PreviewStage, usePreview, type BridgeMessage, type RenderFn } from "@/dev/studio-lab/shell/preview";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import type { Profile } from "@/lib/studio-render/sections";

export type ShellProps = {
  athletes: { slug: string; name: string }[];
  athlete: string;
  profile: Profile;
  catalog: LookCatalogEntry[];
  fonts?: "fallback" | "google";
  /** For tests: how the page is built, how long saves take, and how the page is left. */
  render?: RenderFn;
  timing?: { pauseMs: number; saveMs: number; renderMs: number };
  navigate?: (url: string) => void;
};

const DEVICES = [{ id: "desktop", label: "Desktop" }, { id: "phone", label: "Phone" }];
const MODES = [{ id: "edit", label: "Edit" }, { id: "visitor", label: "View as visitor", short: "Visitor" }];

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export function StudioShell({ athletes, athlete, profile, catalog, fonts = "fallback", render, timing = { pauseMs: 1500, saveMs: 400, renderMs: 320 }, navigate }: ShellProps) {
  const [state, dispatch] = useReducer(reduce, profile, initialState);
  const [ready, setReady] = useState(false);
  const [details, setDetails] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const scrollY = useRef(0);
  /**
   * The profile as it was when the athlete confirmed replacing the page, so the browser does not ask a
   * second time about THAT work. Any edit made after the confirmation is new work, and warns again.
   */
  const confirmedProfile = useRef<Profile | null>(null);
  const latestProfile = useRef(state.profile);
  // Kept current after each render, never during it.
  useEffect(() => {
    latestProfile.current = state.profile;
    // The exemption is for that one state of the page. The moment the profile is anything else (an edit),
    // it is gone for good: undoing back to the confirmed state does not bring it back.
    if (confirmedProfile.current !== null && confirmedProfile.current !== state.profile) confirmedProfile.current = null;
  }, [state.profile]);
  // `ready` fades the page in once mounted (Willy: body.is-ready).
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const commit: Commit = useCallback((change, key = null) => dispatch({ type: "commit", change, key, now: Date.now() }), []);
  const report = useMemo(() => describeSave(state), [state]);
  const preview = usePreview({ profile: state.profile, view: state.view, opening: state.opening, fonts, render, delay: timing.renderMs });

  // The mock save: after typing pauses, "saves" what is pending. It stores nothing.
  useEffect(() => {
    if (report.pending.length === 0 && !state.saving) return;
    const start = setTimeout(() => dispatch({ type: "mock-save-start" }), timing.pauseMs);
    const finish = setTimeout(() => dispatch({ type: "mock-save-finish", now: Date.now() }), timing.pauseMs + timing.saveMs);
    return () => { clearTimeout(start); clearTimeout(finish); };
  }, [state.profile, report.pending.length, state.saving, timing.pauseMs, timing.saveMs]);

  // Leaving the page loses everything unsaved, including fields a draft cannot hold.
  useEffect(() => {
    if (report.unsavedCount === 0) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (confirmedProfile.current !== null && confirmedProfile.current === latestProfile.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [report.unsavedCount]);

  // Undo, redo and Escape, but never while typing.
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (typing(event.target)) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === "z") { event.preventDefault(); dispatch({ type: event.shiftKey ? "redo" : "undo" }); }
      else if (mod && event.key.toLowerCase() === "y") { event.preventDefault(); dispatch({ type: "redo" }); }
      else if (event.key === "Escape") dispatch({ type: "go", screen: "home" });
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  const onMessage = useCallback((message: BridgeMessage) => {
    if (message.kind === "scroll") scrollY.current = message.y;
    else if (message.kind === "pick" && state.view === "edit") dispatch({ type: "pick", section: message.section, field: message.field });
  }, [state.view]);

  const go = (url: string) => (navigate ?? ((u: string) => window.location.assign(u)))(url);
  const pickAthlete = (slug: string) => {
    if (!slug || slug === athlete) return;
    const url = "/studio-lab/studio?athlete=" + encodeURIComponent(slug);
    if (report.unsavedCount > 0) setLeaving(url);
    else go(url);
  };

  const phoneView = state.device === "phone";
  return (
    <div className={"studio-root" + (ready ? " is-ready" : "") + (state.view === "visitor" ? " is-visitor" : "")} data-testid="studio-shell" data-device={state.device}>
      <a className="skip" href="#panel">Skip to the tools</a>
      <header className="bar">
        <h1 className="sr-only">Athlesite Studio: edit your page (local mock)</h1>
        <div className="brand"><span aria-hidden="true">Athlesite</span><span>Studio</span></div>
        <div className="bar-mid">
          {/* The slots keep Willy's ids: his narrow-screen rules hide the size switch (a phone is the phone view). */}
          <div id="device-slot"><Seg label="Preview size" value={state.device} items={DEVICES} onPick={(id) => dispatch({ type: "device", device: id as Device })} /></div>
          <div id="mode-slot"><Seg label="Mode" value={state.view} items={MODES} onPick={(id) => dispatch({ type: "view", view: id as View })} /></div>
          <button type="button" className="btn" id="play" aria-label="Play opening" onClick={() => dispatch({ type: "play" })}>
            <Icon d={ICONS.play} solid /><span>Play opening</span>
          </button>
        </div>
        <div className="bar-end">
          <button type="button" className="icon-btn" id="undo" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo(state)} onClick={() => dispatch({ type: "undo" })}><Icon d={ICONS.undo} /></button>
          <button type="button" className="icon-btn" id="redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo(state)} onClick={() => dispatch({ type: "redo" })}><Icon d={ICONS.redo} /></button>
          <div className="menu-wrap">
            <p className="save-state" id="save-state" aria-live="polite" data-state={report.state} data-unsaved={report.unsavedCount} style={report.cannotSave.length > 0 ? { color: "var(--warn)" } : undefined}>{report.text}</p>
            <button type="button" className="link-btn" aria-expanded={details} aria-controls="save-detail" onClick={() => setDetails((d) => !d)}>Details</button>
            <div className="menu" id="save-detail" role="status" hidden={!details} style={{ right: 0, minWidth: 280, padding: 12, fontSize: 12.5 }}>{report.detail}</div>
          </div>
          <button type="button" className="btn btn-publish" disabled title="Publishing is not connected in this local shell" style={{ opacity: 0.45 }}>Publish</button>
          <label className="test-pick" title="Internal: load a fictional test athlete (replaces the page)">
            <span>Test athlete</span>
            <select value={athlete} aria-label="Test athlete" onChange={(e) => pickAthlete(e.target.value)}>
              {athletes.map((a) => <option key={a.slug} value={a.slug}>{a.name}</option>)}
            </select>
          </label>
        </div>
      </header>

      <main className="work">
        <PreviewStage preview={preview} device={state.device} view={state.view} onMessage={onMessage} scrollY={scrollY} label="Preview of your page" />
        <Panel state={state} catalog={catalog} commit={commit} dispatch={dispatch} />
      </main>

      {leaving ? (
        <div className="menu" role="alertdialog" aria-label="Replace this page?" style={{ position: "fixed", left: "50%", top: 80, transform: "translateX(-50%)", zIndex: 95, padding: 16, maxWidth: 420, display: "grid", gap: 10 }}>
          <p style={{ margin: 0 }}>Switching athlete replaces this page. {report.unsavedCount} {report.unsavedCount === 1 ? "thing is" : "things are"} unsaved (nothing is stored in this mock) and would be lost.</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setLeaving(null)}>Keep editing</button>
            <button type="button" className="btn btn-remix" onClick={() => { const url = leaving; setLeaving(null); confirmedProfile.current = latestProfile.current; go(url); }}>Replace the page</button>
          </div>
        </div>
      ) : null}
      <p className="sr-only" aria-live="polite">{phoneView ? "Previewing the phone view." : "Previewing the computer view."}</p>
    </div>
  );
}
