"use client";

/**
 * The Studio editor shell: top bar, preview and tools panel.
 *
 * Ported from Willy's `studio.html` and `app.js` (design-v1.2): Desktop/Phone, Edit/View as
 * visitor, Play opening, Undo/Redo, the save state, the test-athlete menu. By itself it is
 * connected to nothing: with `connection` the draft adapter saves, and without it (the lab's own test athletes) "saving" is
 * a stand-in (`model.ts`) that stores nothing, and the status line says so. Fields a draft cannot hold are
 * counted as unsaved work, and leaving the page (closing the tab, or switching athlete) warns
 * while any exist. Willy owns the design of real save and error states.
 * Not ported: File menu (save/open a page file), first run, Remix.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";

import { Icon, ICONS, RefusedFieldsContext, Seg } from "@/studio/shell/controls";
import { PublishReview } from "@/studio/shell/PublishReview";
import { publishPreview, reviewBase, reviewProbes, type PublishPreview } from "@/studio/shell/publish-preview";
import { followReview, openReview, publishRequest, publishTarget, reviewIsStale, withLive, type Review, type ReviewNow } from "@/studio/shell/review-binding";
import { LiveNow, PublishOutcome } from "@/studio/shell/PublishParts";
import type { Publishing } from "@/studio/shell/publishing";
import { usePublishing } from "@/studio/shell/use-publishing";
import type { IdGenerator } from "@/lib/studio-film-id";
import { canRedo, canUndo, describeSave, initialState, reduce, type Action, type Device, type SaveReport, type View } from "@/studio/shell/model";
import { PlaceContext, type StudioPlace } from "@/studio/shell/place";
import { ConflictBanner } from "@/studio/shell/ConflictBanner";
import { connectedReport } from "@/studio/shell/connected";
import { DraftCover } from "@/studio/shell/DraftCover";
import { useStudioDraft } from "@/studio/shell/use-studio-draft";
import type { ConflictChoice, ConflictOutcome, StudioDraftAdapter } from "@/lib/studio-draft-adapter";
import { sameValue, type StudioProfile } from "@/lib/studio-draft-mapping";
import { Panel, type Commit } from "@/studio/shell/panel";
import { PhoneDock } from "@/studio/shell/PhoneDock";
import { forRender, withPhotoUrl } from "@/studio/shell/photo-preview";
import type { PhotoPanel } from "@/studio/shell/PhotoControl";
import { useDraftPhotos, type PhotoSource } from "@/studio/shell/use-draft-photos";
import { browserMedia, useDockTuck, useMedia, type MediaSource } from "@/studio/shell/dock-hooks";
import { PHONE_QUERY, SMALL_VIEWS, dockInReach, isSectionScreen, previewDevice, tabOf, type DockTab, type SmallView } from "@/studio/shell/dock-logic";
import { movedIn, restoredNote, whatChanged, type Place } from "@/studio/shell/restored";
import { PreviewStage, renderOverHttp, usePreview, type BridgeMessage, type PreviewState, type RenderFn } from "@/studio/shell/preview";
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
  /** For tests: makes the id of a new film row. */
  newId?: IdGenerator;
  /**
   * For tests: what the mock save does on each attempt (default: it works), and whether a check finds an uncertain
   * save. The shell never retries a failed or uncertain save by itself, whatever these say.
   */
  mock?: { outcome?: (attempt: number) => "saved" | "failed" | "uncertain"; found?: (attempt: number) => boolean };
  /**
   * Connected: saving, status, conflicts and identity are the draft adapter's, over a MOCK backend. Without it the
   * shell keeps its own stand-in save (`mock`). `profile` is then the neutral base the page falls back to while no
   * draft may be shown; the draft itself arrives through the adapter.
   */
  connection?: { adapter: StudioDraftAdapter };
  /** Connected only: the athlete's private draft photos (the lab's storage model). Without it the Studio has no photo control. */
  photos?: PhotoSource;
  /** Connected only: publishing through the lab's LOCAL backend. Without it the review says publishing is not connected. */
  publishing?: Publishing;
  /** For tests: how media queries are answered (the phone layout, reduced motion). Defaults to the browser's. */
  media?: MediaSource;
  /** Connected only: what stands under the words of the cover when nothing may be shown (the local lab's sign-in form). */
  coverSlot?: React.ReactNode;
  /**
   * Connected only: set when a sign-out the athlete asked for did not end the session. The words of the cover and the
   * status line are then this notice, never "you signed out": the editor has hidden the draft for the sign-out, but the
   * session is still held.
   */
  coverNotice?: { title: string; detail: string; busy?: boolean };
  /** The product, or the development lab (the default). It decides the words, and which boxes are offered. */
  place?: StudioPlace;
  /** The app's account menu, at the end of the bar. It is there whether or not a draft is shown. */
  account?: React.ReactNode;
};

const DEVICES = [{ id: "desktop", label: "Desktop" }, { id: "phone", label: "Phone" }];
const RESTORE_NOTE_MS = 2600;
const lookOf = (profile: Profile, catalog: LookCatalogEntry[]) => catalog.find((l) => l.id === profile.design.look) ?? catalog[0];
const MODES = [{ id: "edit", label: "Edit" }, { id: "visitor", label: "Preview" }];
/** The bar's size switch: two small icons, their words kept as the names (design-v1.11 `app.js`). */
const BAR_DEVICES = [
  { id: "desktop", label: "Desktop", icon: "M5 4.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM9 20h6M12 16.5V20" },
  { id: "phone", label: "Phone", icon: "M9.5 3h5A2.5 2.5 0 0 1 17 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 18.5v-13A2.5 2.5 0 0 1 9.5 3zM11 17.8h2" },
];
/** Athlesite's full-color mark, the approved file. It is drawn for dark backgrounds, so on the white bar it sits on an ink tile. */
export const BRAND_MARK = "/brand/athlesite-mark-on-dark.png";

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** The page as inert nodes: a template's content never runs scripts and never loads images or anything else. */
function inertPage(html: string): DocumentFragment {
  const holder = document.createElement("template");
  holder.innerHTML = html;
  return holder.content;
}

export function StudioShell({ athletes, athlete, profile, catalog, fonts = "fallback", render, timing = { pauseMs: 1500, saveMs: 400, renderMs: 320 }, navigate, newId, mock, connection, photos, publishing, coverSlot, coverNotice, place = "lab", account, media = browserMedia }: ShellProps) {
  const [state, dispatch] = useReducer(reduce, undefined, () => initialState(profile, { owner: athlete, newId }));
  const [ready, setReady] = useState(false);
  const [details, setDetails] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  /** The open review: the page as it was when it opened, and the stored revision that held it (review-binding.ts). Null when closed. */
  const [reviewing, setReviewing] = useState<Review | null>(null);
  const reviewed = reviewing?.profile ?? null;
  /** What the review found, with the profile it is about: an answer for an older opening is never shown. */
  const [found, setFound] = useState<{ of: Profile; preview: PublishPreview | null; problem: string | null } | null>(null);
  const review = found !== null && found.of === reviewed ? found.preview : null;
  const reviewProblem = found !== null && found.of === reviewed ? found.problem : null;
  const reviewingRef = useRef(false);
  const decided = useRef(new Map<number, "saved" | "failed" | "uncertain">());
  const scrollY = useRef(0);
  /**
   * Set when the athlete confirms replacing the page, so the browser does not ask a second time about
   * THAT work. It is cleared in the same synchronous step as any change to the page (an edit, an undo,
   * a redo), before React renders anything, so there is no moment in which new or restored work is
   * exempt, and Undo back to the confirmed state does not bring it back.
   */
  const confirmedLeave = useRef(false);
  // What Undo or Redo last brought back (see `travel` below). A newer change makes it stale, so `send` drops it.
  const [travelled, setTravelled] = useState<{ key: string; id: number; text: string; visible: boolean; place: Place | null; from: PreviewState } | null>(null);
  const send = useCallback((action: Action) => {
    if (action.type === "commit" || action.type === "undo" || action.type === "redo") confirmedLeave.current = false;
    if (action.type === "commit") setTravelled(null);
    dispatch(action);
  }, []);

  // `ready` fades the page in once mounted (Willy: body.is-ready).
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const commit: Commit = useCallback((change, key = null) => send({ type: "commit", change, key, now: Date.now(), owner: athlete }), [send, athlete]);
  const adapter = connection?.adapter ?? null;
  const rawView = useStudioDraft(adapter);
  const draftView = useMemo(
    () => (rawView && coverNotice && !rawView.studio ? { ...rawView, status: { ...rawView.status, text: coverNotice.busy ? "Signing out…" : "Sign-out failed", title: coverNotice.title, signInLabel: undefined, short: coverNotice.busy ? "Signing out…" : "Not signed out", detail: coverNotice.detail, actions: [] } } : rawView),
    [rawView, coverNotice]
  );
  const mockReport = useMemo(() => describeSave(state), [state]);
  // Connected, the adapter's status is the only one: "saved" is never claimed on the shell's own word.
  const report: SaveReport = draftView && adapter ? connectedReport(draftView, adapter.hasUnsavedWork()) : mockReport;
  const draftId = draftView?.studio ? draftView.loadId : null;
  const showing = !adapter || (draftView !== null && draftView.studio !== null && state.loadedFrom === draftView.loadId);
  // The fields the draft refused, as `data.name` paths: only the editor's own per-field report, and only while the page is shown.
  const refusedFields = useMemo(() => new Set(showing && draftView ? draftView.status.refused.map((name) => `data.${name}`) : []), [showing, draftView]);
  const [resolving, setResolving] = useState(false);
  const [resolved, setResolved] = useState<ConflictOutcome | null>(null);
  const resolve = useCallback(async (choice: ConflictChoice) => {
    if (!adapter) return;
    setResolving(true);
    setResolved(null);
    try { setResolved(await adapter.resolveConflict(choice)); } finally { setResolving(false); }
  }, [adapter]);

  // What the Studio shows is whatever the adapter hands it, and nothing when it hands nothing: a draft is loaded when
  // its `loadId` is new, and the profile (history included) is dropped back to the neutral base the moment nothing may
  // be shown (signed out, another account, unreachable), so no draft stays in this page's memory behind a cover.
  useEffect(() => {
    if (!adapter || !draftView) return;
    if (draftView.studio) {
      if (state.loadedFrom !== draftView.loadId) dispatch({ type: "load", profile: draftView.studio as Profile, loadId: draftView.loadId, epoch: draftView.epoch });
    } else if (state.loadedFrom !== null) {
      dispatch({ type: "load", profile, loadId: null, keepScreen: resolving, epoch: draftView.epoch });
    }
  }, [adapter, draftView, state.loadedFrom, profile, resolving]);

  // Every change goes to the adapter, which sends only what differs from what the draft was told. Only while this
  // profile IS the adapter's current load: never the neutral base, and never a profile from before a reload.
  useEffect(() => {
    if (!adapter || draftId === null || state.loadedFrom !== draftId) return;
    adapter.studioChanged(state.profile as unknown as StudioProfile);
  }, [adapter, draftId, state.loadedFrom, state.profile]);
  // — The athlete's private draft photo (connected only). Everything about a photo belongs to one sign-in of one account and is dropped
  //   with it. The photo shown is always the one the draft's own path names. —
  const dockKey = `${draftView?.epoch ?? "-"}|${state.loadedFrom ?? "-"}`;
  const photoPath = typeof (state.profile.data as Record<string, unknown>).heroPhotoPath === "string" ? ((state.profile.data as Record<string, unknown>).heroPhotoPath as string) : null;
  // The scope belongs to one SIGN-IN of one account (the identity epoch), not to one load of the draft: taking the other tab's
  // version reloads the same account's draft and must not lose what is left to clean up. A sign-out or another account ends it.
  const photosLive = !!photos && !!adapter && draftView !== null && draftView.draft.status !== "signed-out" && draftView.draft.status !== "account-changed";
  const draftPhotos = useDraftPhotos(photos, String(draftView?.epoch ?? "-"), photosLive);
  const shownPhoto = photoPath !== null ? draftPhotos.snap.displays.get(photoPath) ?? null : null;
  const photoUrl = shownPhoto?.dataUrl ?? null;
  /** The fingerprint of the exact bytes shown: null without a photo, undefined until they are. */
  const photoHash = photoPath === null ? null : shownPhoto === null ? undefined : `${shownPhoto.sha256}`;
  const coverProfile = useMemo(() => (photos ? withPhotoUrl(state.profile, photoUrl) : state.profile), [photos, state.profile, photoUrl]);
  const renderProfile = useMemo(() => (photos ? forRender(state.profile, photoUrl !== null) : state.profile), [photos, state.profile, photoUrl]);
  const preview = usePreview({ profile: renderProfile, view: state.view, identity: `${athlete}|${draftView?.epoch ?? "-"}|${state.loadedFrom ?? "-"}`, photo: photoUrl, opening: state.opening, fonts, render, delay: timing.renderMs });
  const confirmedSaved = !!draftView && draftView.status.kind === "saved" && draftView.status.pending.length === 0 && !adapter?.hasUnsavedWork();
  useEffect(() => { draftPhotos.scope?.want(photoPath); }, [draftPhotos.scope, photoPath]);
  // The review follows the page it is about, and is dropped, with what it found, as soon as that draft is not the one shown.
  const reviewNow: ReviewNow = {
    profile: state.profile, load: dockKey, showing,
    stored: confirmedSaved && draftView?.draft.status === "ready" ? draftView.draft.stored : null,
    photo: photoHash,
  };
  const published = usePublishing(publishing);
  const openings = useRef(0);
  const startReview = () => {
    const nth = ++openings.current;
    setReviewing(openReview(reviewNow, nth));
    // The public page is read afresh for this review, and kept with it: a publish or unpublish made elsewhere afterwards is refused.
    if (publishing) void publishing.readLive().then((live) => setReviewing((open) => withLive(open, nth, live)));
  };
  const followed = reviewing && followReview(reviewing, reviewNow);
  if (followed !== reviewing) setReviewing(followed);
  if (found !== null && found.of !== reviewed) setFound(null);
  // What the dialog may send is only what its review holds (review-binding.ts), one attempt at a time. An attempt that ended belongs
  // to the values it named: the same review is not sent a second time after success or refusal.
  const attempt = published?.state ?? null;
  const request = followed && publishing ? publishRequest(followed, reviewNow) : null;
  const busy = attempt?.kind === "sending" || attempt?.kind === "uncertain";
  const spent = (attempt?.kind === "published" || attempt?.kind === "refused") && request !== null && sameValue(attempt.request, request);
  const checked = review !== null && review.checked && !review.needsName;
  // Only uploads no draft has ever named are deleted, and only once the draft is CONFIRMED saved. A replaced or removed photo stays:
  // an Undo here, or another tab, may still name it.
  useEffect(() => { draftPhotos.scope?.settle({ current: photoPath, saved: confirmedSaved }); }, [draftPhotos.scope, photoPath, confirmedSaved, draftPhotos.snap]);
  const loadedFromRef = useRef(state.loadedFrom);
  useEffect(() => { loadedFromRef.current = state.loadedFrom; }, [state.loadedFrom]);
  const photoPanel: PhotoPanel | undefined = photos && draftPhotos.scope
    ? {
        display: shownPhoto,
        named: photoPath !== null,
        loading: photoPath !== null && draftPhotos.snap.loading.has(photoPath),
        busy: draftPhotos.snap.busy,
        saved: confirmedSaved,
        notice: draftPhotos.snap.notice,
        orphans: draftPhotos.snap.orphans.length,
        upload: (file) => {
          const scope = draftPhotos.scope!;
          const startedAt = loadedFromRef.current;
          void scope.upload(file).then((result) => {
            if (result.kind !== "uploaded") return;
            if (loadedFromRef.current !== startedAt) {
              // The draft was reloaded while the photo went up: it is not added to a draft it was not chosen for.
              scope.release(result.path);
              scope.note({ kind: "not-added", message: "The photo was uploaded, but your page changed while it went up, so it wasn’t added. The copy is cleaned up once your draft is saved." });
              return;
            }
            // One edit: the path (and the focus point and zoom Willy's Studio resets to), so one Undo takes it back.
            commit((p) => { Object.assign(p.data as Record<string, unknown>, { heroPhotoPath: result.path, heroPhotoPositionX: 0.5, heroPhotoPositionY: 0.35, heroPhotoZoom: 1 }); }, null);
            scope.note({ kind: "uploaded", message: "Photo uploaded. Saving it to your draft…" });
          });
        },
        remove: () => {
          const scope = draftPhotos.scope!;
          commit((p) => { (p.data as Record<string, unknown>).heroPhotoPath = null; }, null);
          scope.note({ kind: "removed", message: "Photo removed from your draft. Undo can bring it back." });
        },
      }
    : undefined;

  // The mock save: after typing pauses, "saves" what is pending. It stores nothing.
  useEffect(() => {
    if (adapter) return; // connected: the adapter decides when to send
    // A failed or unknown save stops everything: nothing is sent again until the athlete chooses.
    if (state.saving || state.problem || report.pending.length === 0) return;
    // Typing restarts the pause, as it should: the save has not started yet.
    const start = setTimeout(() => dispatch({ type: "mock-save-start", owner: athlete }), timing.pauseMs);
    return () => clearTimeout(start);
  }, [adapter, state.profile, state.problem, state.saving, report.pending.length, timing.pauseMs, athlete]);

  // A save that has started finishes on its own clock, whatever is typed meanwhile: it carries what it started with, and
  // later edits wait for the next attempt. Its completion names the attempt, so a late one can never settle another.
  // One outcome per attempt, decided once.
  useEffect(() => {
    if (adapter || !state.saving) return;
    const attempt = state.attempt;
    if (!decided.current.has(attempt)) decided.current.set(attempt, mock?.outcome?.(attempt) ?? "saved");
    const outcome = decided.current.get(attempt)!;
    const finish = setTimeout(() => dispatch(
      outcome === "failed" ? { type: "mock-save-fail", owner: athlete, attempt }
        : outcome === "uncertain" ? { type: "mock-save-uncertain", owner: athlete, attempt }
        : { type: "mock-save-finish", now: Date.now(), owner: athlete, attempt }
    ), timing.saveMs);
    return () => clearTimeout(finish);
  }, [adapter, state.saving, state.attempt, timing.saveMs, athlete, mock]);

  // Leaving the page loses everything unsaved, including fields a draft cannot hold.
  useEffect(() => {
    if (report.unsavedCount === 0) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (confirmedLeave.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [report.unsavedCount]);

  // — Undo and Redo show what came back (design-v1.11): the page goes to it and outlines it; where the page cannot show it
  // (a phone's tools cover the page, or it is not on the page) a short note names it. —
  const travels = useRef(0);
  const travel = useRef<(direction: "undo" | "redo") => void>(() => undefined);

  // Undo, redo and Escape, but never while typing.
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (typing(event.target) || reviewingRef.current) return; // a review is open: it describes the page as it was opened
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === "z") { event.preventDefault(); travel.current(event.shiftKey ? "redo" : "undo"); }
      else if (mod && event.key.toLowerCase() === "y") { event.preventDefault(); travel.current("redo"); }
      else if (event.key === "Escape" && !document.querySelector("[data-escape-owned]")) dispatch({ type: "go", screen: "home" });
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  // — The phone dock (design-v1.10): My page, Design, and the athlete's own cover (Preview), on screens under 800px. —
  // It exists only while a draft is shown. The tab is read off the view and the screen, so there is no second copy of "where
  // the athlete is" to go stale, and the epoch and load that key it reset everything the dock holds.
  const phone = useMedia(PHONE_QUERY, media);
  const reducedMotion = useMedia("(prefers-reduced-motion: reduce)", media);
  const dockOn = phone && showing;
  const tab: DockTab = tabOf(state.view, state.screen);
  const rootRef = useRef<HTMLDivElement>(null);
  // How a phone shows the page (design-v1.10): Phone by default; the athlete may check Computer in the visitor view. The choice
  // belongs to one draft load, so another account, or the same one reopened, starts on Phone and inherits no preview.
  const [smallPick, setSmallPick] = useState<{ key: string; value: SmallView }>({ key: dockKey, value: "phone" });
  const small: SmallView = smallPick.key === dockKey ? smallPick.value : "phone";
  const previewSize: Device = previewDevice({ dock: dockOn, view: state.view, small, device: state.device });
  const tuck = useDockTuck({ enabled: dockOn, root: rootRef, resetKey: dockKey });
  const [dockFocus, setDockFocus] = useState(0);
  const still = reducedMotion || state.profile.design.motion === "calm" || state.profile.design.motion === "off";
  // On a phone the tools are the whole screen (My page, Design) or away (Preview): the old Peek/Split/Full heights are not used.
  useEffect(() => {
    if (dockOn && state.view === "edit" && state.sheet !== "full") dispatch({ type: "sheet", sheet: "full" });
  }, [dockOn, state.view, state.sheet]);
  // Another account, or the same one reopened, always starts on My page: nobody inherits a Preview. Whenever nothing may be
  // shown (signed out, another account arriving, unreachable) a Preview is dropped, and so it is on an identity epoch change.
  const lastEpoch = useRef(draftView?.epoch);
  useEffect(() => {
    const changed = lastEpoch.current !== draftView?.epoch;
    lastEpoch.current = draftView?.epoch;
    if (phone && state.view === "visitor" && (changed || (adapter !== null && !showing))) dispatch({ type: "view", view: "edit" });
  }, [draftView?.epoch, phone, state.view, showing, adapter]);
  const pickTab = useCallback((next: DockTab, from: HTMLElement | null) => {
    tuck.settle();
    tuck.show();
    if (next === "preview") {
      if (state.view !== "visitor") dispatch({ type: "view", view: "visitor" });
      // The page grows out of the cover that was tapped: transform and opacity only, and not at all with still motion.
      const canvas = rootRef.current?.querySelector<HTMLElement>("#canvas");
      if (from && canvas && !still && typeof canvas.animate === "function") {
        const a = from.getBoundingClientRect(), c = canvas.getBoundingClientRect();
        if (a.width && c.width) {
          const origin = `${a.left + a.width / 2 - c.left}px ${a.top + a.height / 2 - c.top}px`;
          canvas.animate([{ transformOrigin: origin, transform: `scale(${Math.max(0.08, Math.min(1, a.width / c.width)).toFixed(3)})`, opacity: 0.2 }, { transformOrigin: origin, transform: "none", opacity: 1 }], { duration: 420, easing: "cubic-bezier(.23,1,.32,1)" });
        }
      }
      return;
    }
    if (state.view === "visitor") dispatch({ type: "view", view: "edit" });
    // From Preview, My page goes back to the editor that was open (its own Back leads home); otherwise it is the home screen.
    if (next === "design") dispatch({ type: "go", screen: "design" });
    else if (!(tab === "preview" && isSectionScreen(state.screen))) dispatch({ type: "go", screen: "home" });
  }, [tuck, state.view, state.screen, tab, still]);
  // Escape leaves Preview for My page (never while a dialog or the review is open) and puts the focus on the dock.
  const escapeOwned = dockOn && tab === "preview" && reviewing === null;
  useEffect(() => {
    if (!escapeOwned) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("dialog[open], [role=alertdialog]")) return;
      pickTab("page", null);
      setDockFocus((n) => n + 1);
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [escapeOwned, pickTab]);

  const onMessage = useCallback((message: BridgeMessage) => {
    if (message.kind === "input") { tuck.touched(); return; }
    if (message.kind === "restored") { if (!message.found) setTravelled((t) => (t ? { ...t, visible: true } : t)); return; }
    if (message.kind === "scroll") { scrollY.current = message.y; if (tab === "preview") tuck.pageScrolled(message.y); }
    else if (message.kind === "pick" && state.view === "edit") dispatch({ type: "pick", section: message.section, field: message.field });
  }, [state.view, tab, tuck]);

  const go = (url: string) => (navigate ?? ((u: string) => window.location.assign(u)))(url);
  const pickAthlete = (slug: string) => {
    if (!slug || slug === athlete) return;
    const url = "/studio-lab/studio?athlete=" + encodeURIComponent(slug);
    if (report.unsavedCount > 0) setLeaving(url);
    else go(url);
  };

  const phoneView = previewSize === "phone";
  const barName = [state.profile.data.firstName, state.profile.data.lastName].filter((x) => typeof x === "string" && x.trim() !== "").join(" ") || "Your page";

  useLayoutEffect(() => {
    travel.current = (direction) => {
      const stack = direction === "undo" ? state.past : state.future;
      const target = stack[stack.length - 1];
      if (!target) return;
      send({ type: direction });
      const what = whatChanged(state.profile, target, (p) => lookOf(p, catalog)?.order ?? [], movedIn(direction === "undo" ? state.profile : target));
      const covered = dockOn && state.view !== "visitor";
      travels.current += 1;
      setTravelled({ key: dockKey, id: travels.current, text: restoredNote(direction, what), visible: covered, place: covered ? null : what?.place ?? null, from: preview });
    };
  });
  // The note goes on its own; a newer change to the page makes it, and the place it names, stale.
  useEffect(() => {
    if (!travelled) return;
    const timer = setTimeout(() => setTravelled(null), RESTORE_NOTE_MS);
    return () => clearTimeout(timer);
  }, [travelled]);
  const shownTravel = travelled && travelled.key === dockKey && showing ? travelled : null;
  const showRequest = useMemo(() => (shownTravel?.place ? { id: shownTravel.id, place: shownTravel.place, from: shownTravel.from } : null), [shownTravel]);

  // The review reads the real visitor page for the profile as it was when the review opened.
  useEffect(() => {
    reviewingRef.current = reviewed !== null;
    if (reviewed === null) return;
    const controller = new AbortController();
    (async () => {
      try {
        // The page as it would be, and once more for each fact with only that fact taken out: a fact is "seen" when its
        // page differs. Only public views are ever sent.
        const query = new URLSearchParams({ view: "visitor", fonts }).toString();
        // One page that cannot be built ends the whole review at once: no half-claims, and no waiting on the others.
        const build = async (view: Profile): Promise<DocumentFragment> => {
          const result = await (render ?? renderOverHttp)(photos ? forRender(view, false) : view, query, controller.signal);
          if (!("srcDoc" in result)) throw new Error("render");
          return inertPage(result.srcDoc);
        };
        const probes = reviewProbes(reviewed);
        const [page, ...pages] = await Promise.all([build(reviewBase(reviewed)), ...probes.map((p) => build(p.variant))]);
        if (controller.signal.aborted) return;
        setFound({ of: reviewed, preview: publishPreview(reviewed, page, Object.fromEntries(probes.map((p, i) => [p.key, pages[i]]))), problem: null });
      } catch {
        if (!controller.signal.aborted) setFound({ of: reviewed, preview: null, problem: "Couldn’t build the page visitors would get, so there is nothing to check yet. Close this and try again." });
      }
    })();
    return () => controller.abort();
  }, [reviewed, render, fonts, photos]);
  return (
    <PlaceContext.Provider value={place}>
    <div className={"studio-root" + (ready ? " is-ready" : "") + (state.view === "visitor" ? " is-visitor" : "") + (dockOn ? " has-dock" : "")} data-testid="studio-shell" data-device={previewSize} data-escape-owned={escapeOwned ? "" : undefined} ref={rootRef}>
      <a className="skip" href="#panel">Skip to the tools</a>
      <header className="bar">
        <h1 className="sr-only">Athlesite Studio: edit your page{place === "lab" ? " (local mock)" : ""}</h1>
        <div className="brand">
          <span className="brand-tile">
            {/* eslint-disable-next-line @next/next/no-img-element -- the approved file as it is, at a fixed small size */}
            <img src={BRAND_MARK} alt="Athlesite" width={264} height={190} />
          </span>
          <div className="brand-id">
            {/* The name is the draft's, so it is there only while the draft may be shown. */}
            {showing ? <span className="brand-name" title={barName}>{barName}</span> : null}
            <div
              className="menu-wrap"
              data-escape-owned={details ? "" : undefined}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !details) return;
                e.stopPropagation();
                setDetails(false);
                e.currentTarget.querySelector<HTMLElement>("[aria-controls=save-detail]")?.focus();
              }}
            >
            <p className="save-state" id="save-state" aria-live="polite" data-state={report.state} data-short={draftView ? draftView.status.short : report.problem ? "Not saved" : report.state === "saving" ? "Saving…" : "Saved"} data-kind={draftView?.status.kind} data-unsaved={report.unsavedCount} style={report.cannotSave.length > 0 ? { color: "var(--warn)" } : undefined}>{report.text}</p>
            {showing && draftView?.status.actions.includes("retry") ? <button type="button" className="link-btn" onClick={() => void adapter?.retry()}>Save again</button> : null}
            {/* While the cover is up it offers the same action, so the narrow top bar is not crowded with a second one. */}
            {showing && draftView?.status.actions.includes("recheck") ? <button type="button" className="link-btn" onClick={() => void adapter?.recheck()}>Check sign-in</button> : null}
            {report.problem === "failed" ? <button type="button" className="link-btn" onClick={() => dispatch({ type: "mock-save-retry", owner: athlete })}>Save again</button> : null}
            {report.problem === "uncertain" ? <button type="button" className="link-btn" onClick={() => dispatch({ type: "mock-save-reconcile", owner: athlete, found: mock?.found?.(state.attempt) ?? false, now: Date.now() })}>Check what was saved</button> : null}
            <button type="button" className="link-btn" aria-expanded={details} aria-controls="save-detail" onClick={() => setDetails((d) => !d)}>Details</button>
            <div className="menu" id="save-detail" role="status" hidden={!details} style={{ left: 0, minWidth: 280, padding: 12, fontSize: 12.5 }}>{report.detail}</div>
            </div>
          </div>
        </div>
        {/* While no draft may be shown (signed out, another account, unreachable), the bar has no editing controls at all:
            not disabled, not hidden by style, absent. The status stays, because it only says what is true of the sign-in. */}
        <div className="bar-mid">
          {showing ? (
            <>
              {/* The slots keep Willy's ids. Edit / Preview leads, and the middle never moves as the save status changes. */}
              <div id="mode-slot"><Seg label="Mode" value={state.view} items={MODES} onPick={(id) => dispatch({ type: "view", view: id as View })} /></div>
              <div id="device-slot"><Seg label="Preview size" value={state.device} items={BAR_DEVICES} onPick={(id) => dispatch({ type: "device", device: id as Device })} /></div>
              {/* Shown only in Preview (bar.css): hidden, it is out of the tab order too. */}
              <button type="button" className="btn" id="play" aria-label="Play opening" title="Play opening" onClick={() => dispatch({ type: "play" })}>
                <Icon d={ICONS.play} solid /><span>Play opening</span>
              </button>
            </>
          ) : null}
        </div>
        <div className="bar-end">
          {showing ? (
            <>
              <button type="button" className="icon-btn" id="undo" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo(state)} onClick={() => travel.current("undo")}><Icon d={ICONS.undo} /></button>
              <button type="button" className="icon-btn" id="redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo(state)} onClick={() => travel.current("redo")}><Icon d={ICONS.redo} /></button>
            </>
          ) : null}
          {showing ? <button type="button" className="btn btn-publish" aria-haspopup="dialog" title={place === "app" ? "Review what visitors would see" : publishing ? "Review what visitors would see, then publish (this computer only)" : "Review what visitors would see (publishing is not connected in this local shell)"} data-publish-state={published?.state.kind} onClick={startReview}>Publish</button> : null}
          {adapter ? null : <label className="test-pick" title="Internal: load a fictional test athlete (replaces the page)">
            <span>Test athlete</span>
            <select value={athlete} aria-label="Test athlete" onChange={(e) => pickAthlete(e.target.value)}>
              {athletes.map((a) => <option key={a.slug} value={a.slug}>{a.name}</option>)}
            </select>
          </label>}
          {account}
        </div>
      </header>

      {adapter && draftView && !showing ? (
        <DraftCover status={draftView.status} onAction={(action) => void (action === "retry" ? adapter.retry() : adapter.recheck())}>{coverSlot}</DraftCover>
      ) : null}
      {draftView?.status.kind === "conflict" && showing && adapter ? <ConflictBanner busy={resolving} outcome={resolved} onChoose={(choice) => void resolve(choice)} /> : null}
      {showing ? <main className="work">
        {/* On phones, in visitor view, the size switch has its own strip above the page so it never covers it (Willy B06). */}
        <div className="pv-size">
          {dockOn
            ? <Seg label="See your page on" value={small} items={SMALL_VIEWS} onPick={(id) => setSmallPick({ key: dockKey, value: id as SmallView })} />
            : <Seg label="Preview size" value={state.device} items={DEVICES} onPick={(id) => dispatch({ type: "device", device: id as Device })} />}
        </div>
        <PreviewStage preview={preview} device={previewSize} fillNarrow={dockOn} view={state.view} onMessage={onMessage} scrollY={scrollY} label="Preview of your page" show={showRequest} />
        <RefusedFieldsContext.Provider value={refusedFields}>
          <Panel state={state} catalog={catalog} commit={commit} dispatch={send} fonts={fonts} phone={dockOn} onPreview={(from) => pickTab("preview", from)} coverProfile={coverProfile} photo={photoPanel} />
        </RefusedFieldsContext.Provider>
      </main> : null}

      {dockOn ? (
        <PhoneDock
          key={dockKey}
          tab={tab}
          inReach={dockInReach({ phone, showing, tab, screen: state.screen, tucked: tuck.tucked, typing: tuck.typing })}
          tucked={tuck.tucked}
          typing={tuck.typing}
          away={tab !== "preview" && isSectionScreen(state.screen)}
          still={still}
          profile={coverProfile}
          fonts={fonts}
          focusRequest={dockFocus}
          onPick={pickTab}
          onShow={() => { tuck.show(); setDockFocus((n) => n + 1); }}
        />
      ) : null}

      {reviewing ? (
        <PublishReview
          preview={review}
          problem={reviewProblem}
          stale={reviewIsStale(reviewing, reviewNow)}
          unsaved={adapter !== null && reviewing.target === null}
          target={publishTarget(reviewing, reviewNow)}
          onRecheck={startReview}
          publishing={publishing && published ? {
            onPublish: !publishing.closed && request && checked && !busy && !spent ? () => void publishing.publish(request) : null,
            closed: publishing.closed,
            waitingFor: publishing.closed ? publishing.closed : busy ? "One publish at a time."
              : reviewing.live === "unknown" ? "Your public page couldn’t be read, so nothing can be published yet. Close this and try again."
              : reviewing.photo === undefined ? "Your photo is still loading. You can publish once you can see it." : null,
            done: published.state.kind === "published" && spent,
            outcome: <PublishOutcome snap={published} publishing={publishing} onRecheck={startReview} onReload={adapter && !adapter.hasUnsavedWork() ? () => { setReviewing(null); adapter.reload(); } : null} />,
            live: <LiveNow snap={published} publishing={publishing} />,
          } : undefined}
          onClose={() => setReviewing(null)}
          onVisit={() => { setReviewing(null); dispatch({ type: "view", view: "visitor" }); }}
          onAddName={() => { setReviewing(null); dispatch({ type: "view", view: "edit" }); dispatch({ type: "pick", section: null, field: "name" }); }}
        />
      ) : null}
      {leaving ? (
        <div className="menu" role="alertdialog" aria-label="Replace this page?" style={{ position: "fixed", left: "50%", top: 80, transform: "translateX(-50%)", zIndex: 95, padding: 16, maxWidth: 420, display: "grid", gap: 10 }}>
          <p style={{ margin: 0 }}>Switching athlete replaces this page. {report.unsavedCount} {report.unsavedCount === 1 ? "thing is" : "things are"} unsaved (nothing is stored in this mock) and would be lost.</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setLeaving(null)}>Keep editing</button>
            <button type="button" className="btn btn-remix" onClick={() => { const url = leaving; setLeaving(null); confirmedLeave.current = true; go(url); }}>Replace the page</button>
          </div>
        </div>
      ) : null}
      {/* Always here, so a screen reader hears each one; seen only where the page cannot show what came back. */}
      <p className={shownTravel?.visible ? "restore-note" : "restore-note sr-only"} role="status" data-testid="restore-note">{shownTravel?.text ?? ""}</p>
      <p className="sr-only" aria-live="polite">{phoneView ? "Previewing the phone view." : "Previewing the computer view."}</p>
    </div>
    </PlaceContext.Provider>
  );
}
