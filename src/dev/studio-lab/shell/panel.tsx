"use client";

/**
 * The tools panel: Home (design card and section list), Design, and one screen per section.
 * LOCAL DEVELOPMENT ONLY. Ported from Willy's `panel.js` and `editors.js` with the approved class
 * names. Not ported (U3): screen slide animations, drag to reorder (up/down by keyboard and
 * buttons instead), Remix, "Styles from the examples", photo colors, the first-run tip.
 */

import { useEffect, useRef, type ReactNode } from "react";

import { Block, Cards, FieldControl, ICONS, Icon, ListControl, Seg, Switch } from "@/dev/studio-lab/shell/controls";
import { PICK_FIELDS, hasField } from "@/dev/studio-lab/shell/pick";
import { EDITED_SECTIONS, NOT_IN_SHELL, editorFor, type Field, type ListSpec } from "@/dev/studio-lab/shell/editors";
import { chooseLook, moveSection, setAt, toggleSection, type Action, type ShellState } from "@/dev/studio-lab/shell/model";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import { SECTION_LABELS, editorOrder, hiddenOf, placeOf, privateSections, sectionHasContent, type Profile } from "@/lib/studio-render/sections";

export type Commit = (change: (draft: Profile) => void, key?: string | null) => void;

const asList = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);
const filled = (rows: Record<string, unknown>[], ...keys: string[]) => rows.filter((r) => keys.some((k) => typeof r[k] === "string" && (r[k] as string).trim() !== "")).length;
const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

export function sectionStatus(key: string, profile: Profile): string {
  const d = profile.data;
  if (key === "cover") return d.heroPhotoUrl ? "Photo, name and headline" : "Name and headline, no photo yet";
  if (hiddenOf(profile).includes(key)) return "Hidden from visitors";
  if (!sectionHasContent(key, profile)) return "Empty";
  switch (key) {
    case "film": return count(filled(asList(d.highlightLinks), "label", "url"), "video", "videos");
    case "stats": return count(filled(asList(d.stats), "value"), "number", "numbers");
    case "story": return `${String(d.bio ?? "").trim().split(/\s+/).length} words`;
    case "custom": return `${String((d.custom as Record<string, unknown> | undefined)?.body ?? "").trim().split(/\s+/).length} words`;
    case "milestones": return count(filled(asList(d.milestones), "title"), "milestone", "milestones");
    case "gallery": return count(filled(asList(d.gallery), "src"), "photo", "photos");
    case "details": return [d.schoolOrTeam, placeOf(profile)].filter((x) => typeof x === "string" && x).join(" · ") || "Filled in";
    case "nil": return "Open to NIL";
    default: return "Filled in";
  }
}

const lookOf = (profile: Profile, catalog: LookCatalogEntry[]) => catalog.find((l) => l.id === profile.design.look) ?? catalog[0];
const palettesOf = (look: LookCatalogEntry | undefined, profile: Profile) =>
  look?.palettes.find((p) => p.id === profile.design.palette) ?? look?.palettes[0];

/** The input a click on the page asked for, or null. */
export function fieldKeyFor(field: string | null): string | null {
  return hasField(field) ? PICK_FIELDS[field].key : null;
}

function Screen({ children }: { children: ReactNode }) {
  return <div className="screen">{children}</div>;
}

function Home({ state, catalog, commit, go }: { state: ShellState; catalog: LookCatalogEntry[]; commit: Commit; go: (screen: ShellState["screen"]) => void }) {
  const look = lookOf(state.profile, catalog);
  const palette = palettesOf(look, state.profile);
  const type = look?.types.find((t) => t.id === state.profile.design.type) ?? look?.types[0];
  const order = editorOrder(state.profile, look?.order ?? []);
  const hidden = hiddenOf(state.profile);
  const live = useRef<HTMLParagraphElement>(null);
  const say = (text: string) => { if (live.current) live.current.textContent = text; };
  const row = (key: string, fixed: boolean, index: number) => {
    const name = SECTION_LABELS[key] ?? key;
    const isHidden = hidden.includes(key);
    const empty = !fixed && !sectionHasContent(key, state.profile);
    return (
      <li key={key} className={"sec-row" + (fixed ? " is-fixed" : "") + (empty ? " is-empty" : "") + (isHidden ? " is-hidden" : "")} data-key={key}>
        {fixed ? (
          <span className="grip grip-fixed" aria-hidden="true" />
        ) : (
          <button
            type="button" className="grip" aria-label={`Move ${name}`}
            onKeyDown={(e) => {
              if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
              e.preventDefault();
              commit((p) => moveSection(p, look, key, e.key === "ArrowUp" ? -1 : 1), "order");
              say(`${name}, moved ${e.key === "ArrowUp" ? "up" : "down"}`);
            }}
          >
            <svg className="solid" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
          </button>
        )}
        <button type="button" className="sec-open" onClick={() => go(`section:${key}` as ShellState["screen"])} data-index={index}>
          <span className="sec-name">{name}{privateSections().includes(key) ? <span className="sec-lock" title="Only you can see this section for now. It isn’t on published pages yet.">Private</span> : null}</span>
          <span className="sec-status">{sectionStatus(key, state.profile)}</span>
        </button>
        {fixed ? null : (
          <button
            type="button" className="icon-btn eye" aria-pressed={isHidden}
            aria-label={isHidden ? `Show ${name} on your page` : `Hide ${name} from your page`}
            onClick={() => { commit((p) => toggleSection(p, key), "sections"); say(`${name} ${isHidden ? "shown on" : "hidden from"} your page`); }}
          >
            <Icon d={isHidden ? ICONS.eyeOff : ICONS.eyeOn} />
          </button>
        )}
      </li>
    );
  };
  return (
    <Screen>
      <div className="design-card">
        <button type="button" className="design-open" onClick={() => go("design")}>
          <span className="design-look">{look?.name}</span>
          <span className="design-meta">{[palette?.label, type?.label].filter(Boolean).join(" · ")}</span>
          <span className="design-swatches" aria-hidden="true">
            {[palette?.bg, palette?.accent, palette?.ink].map((c, i) => <i key={i} style={{ background: c }} />)}
          </span>
          <span className="design-go">Design <Icon d={ICONS.go} /></span>
        </button>
      </div>
      <h3 className="list-head">Sections <small>Up and down arrows move a section</small></h3>
      <div className="sec-cover"><ol className="sec-list" aria-label="Cover">{row("cover", true, -1)}</ol></div>
      <ol className="sec-list" aria-label="Sections, in page order">{order.map((key, i) => row(key, false, i))}</ol>
      <p className="list-note">Empty sections stay off your page until you add something to them.</p>
      <p className="sr-only" aria-live="polite" ref={live} />
    </Screen>
  );
}

const PHOTO = [{ id: "", label: "Look default" }, { id: "color", label: "Color" }, { id: "mono", label: "Black & white" }, { id: "duotone", label: "Duotone" }];
const MOTION = [{ id: "full", label: "Full" }, { id: "calm", label: "Calm" }, { id: "off", label: "Off" }];
/** Willy's explanations (design-v1.3 `panel.js`). A visitor's own "reduce motion" setting always wins. */
export const MOTION_NOTES: Record<string, string> = {
  full: "Everything moves: the opening, fade-ins and each look’s scroll moments.",
  calm: "Things fade in, nothing moves: no sliding or zooming, no scroll effects, no moving tickers.",
  off: "Nothing moves, and the opening doesn’t play. Visitors who ask their phone for less motion always get this.",
};

function Design({ state, catalog, commit, play }: { state: ShellState; catalog: LookCatalogEntry[]; commit: Commit; play: () => void }) {
  const look = lookOf(state.profile, catalog);
  const design = state.profile.design;
  const motion = typeof design.motion === "string" && design.motion in MOTION_NOTES ? design.motion : "full";
  const motionOff = motion === "off";
  const last = String(state.profile.data.lastName || state.profile.data.firstName || "Name");
  return (
    <Screen>
      <Block title="Look" hint="Each look has its own cover, sections and opening.">
        <Cards
          label="Look" className="look-cards" value={String(design.look)}
          onPick={(id) => { const next = catalog.find((l) => l.id === id); if (next) commit((p) => chooseLook(p, next), "look"); }}
          items={catalog.map((l) => ({
            id: l.id,
            node: (<><span className="look-name">{l.name}</span><span className="look-line">{l.line}</span><span className="look-dots" aria-hidden="true">{l.palettes.map((p) => <i key={p.id} style={{ background: p.accent }} />)}</span></>),
          }))}
        />
      </Block>
      <Block title="Color">
        <Cards
          label="Color" className="swatch-list" value={palettesOf(look, state.profile)?.id ?? ""}
          onPick={(id) => commit((p) => { p.design.palette = id; p.design.accent = ""; }, "palette")}
          items={(look?.palettes ?? []).map((p) => ({ id: p.id, node: (<><i className="sw" style={{ ["--sw-bg" as string]: p.bg, ["--sw-accent" as string]: p.accent }} aria-hidden="true" /><span>{p.label}</span></>) }))}
        />
      </Block>
      <Block title="Fonts">
        <Cards
          label="Fonts" className="font-cards" value={(look?.types.find((t) => t.id === design.type) ?? look?.types[0])?.id ?? ""}
          onPick={(id) => commit((p) => { p.design.type = id; }, "type")}
          items={(look?.types ?? []).map((t) => ({ id: t.id, node: (<><span className="font-sample">{last}</span><span className="font-label">{t.label}</span><span className="font-note">{t.note}</span></>) }))}
        />
      </Block>
      <Block title="Photo" hint="How your photos are colored across the page.">
        <Seg label="Photo treatment" wrap value={String(design.photo ?? "")} items={PHOTO} onPick={(id) => commit((p) => { p.design.photo = id; }, "photo")} />
      </Block>
      <Block title="Opening">
        <Switch label="Play the opening when someone visits" checked={design.intro !== false && motionOff === false} disabled={motionOff} onToggle={(on) => commit((p) => { p.design.intro = on; }, "intro")} />
        <button type="button" className="btn" disabled={motionOff} onClick={play}><Icon d={ICONS.play} solid />Play it now</button>
      </Block>
      <Block title="Motion" hint="How much your page moves for visitors.">
        <Seg label="Motion" value={motion} items={MOTION} onPick={(id) => commit((p) => { p.design.motion = id; }, "motion")} />
        <p className="hint" data-testid="motion-note">{MOTION_NOTES[motion] ?? MOTION_NOTES.full}</p>
      </Block>
    </Screen>
  );
}

function SectionScreen({ state, catalog, commit, section }: { state: ShellState; catalog: LookCatalogEntry[]; commit: Commit; section: string }) {
  const profile = state.profile;
  const spec = editorFor(section, profile.data.sport);
  const look = lookOf(profile, catalog);
  const hidden = hiddenOf(profile).includes(section);
  const layout = (profile.design.layout ?? {}) as Record<string, unknown>;
  const onField = (path: readonly string[], value: unknown) => commit((p) => setAt(p, path, value), path.join("."));
  const onList = (path: readonly string[], next: unknown[], key: string) => commit((p) => setAt(p, path, next), key);
  return (
    <Screen>
      {privateSections().includes(section) ? (
        <p className="private-note"><span className="sec-lock">Private</span>Published pages don’t show this section yet. Build it now; only you see it for the time being.</p>
      ) : null}
      {spec ? (
        <>
          {spec.note ? <p className="hint" style={{ marginBottom: 12 }}>{spec.note}</p> : null}
          {spec.items.map((item, i) =>
            "fields" in item
              ? <ListControl key={i} spec={item as ListSpec} profile={profile} onList={onList} />
              : <FieldControl key={i} field={item as Field} profile={profile} onChange={onField} />
          )}
        </>
      ) : (
        <p className="hint">
          This section is not editable in the shell yet. What it holds is kept and still shown on your page.
        </p>
      )}
      {section === "cover" ? (
        <Block title="Cover layout">
          <Seg label="Cover layout" wrap value={String(layout.cover ?? "")} items={[{ id: "", label: "Look default" }, ...(look?.covers ?? [])]} onPick={(id) => commit((p) => { p.design.layout = { ...(p.design.layout as object), cover: id }; }, "cover-layout")} />
          <Switch label="Mirror the cover" checked={layout.mirror === true} onToggle={(on) => commit((p) => { p.design.layout = { ...(p.design.layout as object), mirror: on }; }, "mirror")} />
        </Block>
      ) : (
        <Block title="On your page">
          <Switch label="Show on my page" checked={!hidden} onToggle={() => commit((p) => toggleSection(p, section), "sections")} />
          <p className="hint">{hidden ? "Hidden from visitors." : sectionHasContent(section, profile) ? "Visitors see this section." : "Empty, so it’s not on your page yet."}</p>
        </Block>
      )}
      {EDITED_SECTIONS.includes(section as (typeof EDITED_SECTIONS)[number]) ? null : (
        <p className="later"><span>Next step</span>{NOT_IN_SHELL[2]}.</p>
      )}
    </Screen>
  );
}

export function Panel({ state, catalog, commit, dispatch }: { state: ShellState; catalog: LookCatalogEntry[]; commit: Commit; dispatch: (action: Action) => void }) {
  const { screen } = state;
  const section = screen.startsWith("section:") ? screen.slice(8) : null;
  const title = screen === "home" ? "Your page" : screen === "design" ? "Design" : (editorFor(section ?? "", state.profile.data.sport)?.title ?? SECTION_LABELS[section ?? ""] ?? "Section");
  const kicker = screen === "home" ? "Studio" : screen === "design" ? "Look and feel" : "Section";
  const titleRef = useRef<HTMLHeadingElement>(null);
  const screens = useRef<HTMLDivElement>(null);

  // Opening a section moves focus to its title, as Willy's panel does (unless a field was asked for).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!state.focus || fieldKeyFor(state.focus.field) === null) titleRef.current?.focus({ preventScroll: true });
  }, [screen, state.focus]);

  // A click on the page asks for a field: bring it into view, focus it.
  useEffect(() => {
    const key = fieldKeyFor(state.focus?.field ?? null);
    if (!key) return;
    const target = screens.current?.querySelector<HTMLElement>(`[data-fieldkey="${key}"] :is(input,textarea,select)`);
    target?.scrollIntoView?.({ block: "center" });
    target?.focus({ preventScroll: true });
  }, [state.focus, screen]);

  const go = (next: ShellState["screen"]) => dispatch({ type: "go", screen: next });
  return (
    <aside className="panel" id="panel" aria-label="Tools" data-sheet={state.sheet}>
      <button
        type="button" className="sheet-handle" aria-label={state.sheet === "full" ? "Show fewer tools" : "Show more tools"} aria-expanded={state.sheet !== "peek"}
        onClick={() => dispatch({ type: "sheet", sheet: state.sheet === "peek" ? "half" : state.sheet === "half" ? "full" : "peek" })}
      ><span aria-hidden="true" /></button>
      <div className="panel-inner">
        <div className="panel-head">
          <button type="button" className="icon-btn back" aria-label="Back to all sections" hidden={screen === "home"} onClick={() => go("home")}><Icon d={ICONS.back} /></button>
          <div className="panel-title"><small>{kicker}</small><h2 tabIndex={-1} ref={titleRef}>{title}</h2></div>
        </div>
        <div className="panel-screens" ref={screens}>
          {screen === "home" ? <Home state={state} catalog={catalog} commit={commit} go={go} /> : null}
          {screen === "design" ? <Design state={state} catalog={catalog} commit={commit} play={() => dispatch({ type: "play" })} /> : null}
          {section ? <SectionScreen state={state} catalog={catalog} commit={commit} section={section} /> : null}
        </div>
      </div>
    </aside>
  );
}
