"use client";

/**
 * The tools panel: Home (design card and section list), Design, and one screen per section.
 * Ported from Willy's `panel.js` and `editors.js` with the approved class
 * names. Not ported (U3): screen slide animations, drag to reorder (up/down by keyboard and
 * buttons instead), Remix, "Styles from the examples", photo colors, the first-run tip.
 */

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { CoverArt, coverFontsHref, coverKey, lookCoverHtml, publicCoverHtml } from "@/studio/shell/cover-art";
import { PhotoControl, type PhotoPanel } from "@/studio/shell/PhotoControl";
import { Block, Cards, FieldControl, ICONS, Icon, ListControl, Seg, Switch } from "@/studio/shell/controls";
import { PICK_FIELDS, hasField } from "@/studio/shell/pick";
import { EDITED_SECTIONS, NOT_IN_SHELL, editorIn, type Field, type ListSpec } from "@/studio/shell/editors";
import { usePlace } from "@/studio/shell/place";
import { chooseLook, knownFilmIds, moveSection, setAt, toggleSection, type Action, type ShellState } from "@/studio/shell/model";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import { SECTION_LABELS, editorOrder, hiddenOf, placeOf, privateSections, publicViewOf, sectionHasContent, type Profile } from "@/lib/studio-render/sections";

export type Commit = (change: (draft: Profile) => void, key?: string | null) => void;

const asList = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);
const filled = (rows: Record<string, unknown>[], ...keys: string[]) => rows.filter((r) => keys.some((k) => typeof r[k] === "string" && (r[k] as string).trim() !== "")).length;
const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** The videos a visitor would get: rows with a link the product's rule accepts (design-v1.8 A2 counts only these). */
const publicVideos = (profile: Profile) => asList(publicViewOf(profile).data.highlightLinks).length;

/** The draft has a cover photo: a web address (the lab's test athletes) or the private photo a draft names. */
const hasCoverPhoto = (profile: Profile) => [profile.data.heroPhotoUrl, (profile.data as Record<string, unknown>).heroPhotoPath].some((x) => typeof x === "string" && x !== "");

/** Neighbouring short fields stand two to a row, as the approved editor pairs them (first and last name, hometown and state). */
export function fieldRows<T extends object>(items: readonly T[]): T[][] {
  const rows: T[][] = [];
  const short = (item: T) => "short" in item && item.short === true;
  for (const item of items) {
    const last = rows.at(-1);
    if (short(item) && last?.length === 1 && short(last[0])) last.push(item);
    else rows.push([item]);
  }
  return rows;
}

export function sectionStatus(key: string, profile: Profile): string {
  const d = profile.data;
  // design-v1.8 A2: what each row says is about what a visitor can see, not about what is typed.
  if (key === "cover") return hasCoverPhoto(profile) ? "Public photo, name and sport" : "Public name and sport · No photo";
  if (hiddenOf(profile).includes(key)) return privateSections().includes(key) ? "Hidden in Edit" : "Hidden from visitors";
  if (!sectionHasContent(key, profile)) return "Empty";
  switch (key) {
    case "film": { const n = publicVideos(profile); return n > 0 ? count(n, "public link", "public links") : "No public links yet"; }
    case "stats": return count(filled(asList(d.stats), "value"), "number", "numbers");
    case "story": return `${String(d.bio ?? "").trim().split(/\s+/).length} words · Public`;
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

/**
 * design-v1.8 A1: one suggested next step, from what a visitor would actually see (the public projection, so a film row
 * with a title and no working link does not count, and a hidden section is skipped). Never saved, never blocks Publish.
 */
export type NextStep = { text: string; section: string | null; field: string | null };
export function nextStep(profile: Profile): NextStep {
  const visible = publicViewOf(profile);
  const hidden = hiddenOf(profile);
  if (!visible.data.sport) return { text: "Choose your sport", section: "cover", field: "data.sport" };
  if (!hidden.includes("film") && asList(visible.data.highlightLinks).length === 0) {
    return { text: "Add a film link", section: "film", field: asList(profile.data.highlightLinks).length > 0 ? "data.highlightLinks.0.url" : null };
  }
  if (!hidden.includes("story") && !String(visible.data.bio ?? "").trim()) return { text: "Write your intro", section: "story", field: "data.bio" };
  return { text: "Check your public page", section: null, field: null };
}

type PanelPhone = { on: boolean; fonts: "fallback" | "google"; onPreview: (from: HTMLElement | null) => void };

/**
 * design-v1.10 My page (phones): the athlete's own public cover, name, look and address, first. Tapping the cover is Preview.
 * It is drawn from the public projection only. Nothing here says the page is live: nothing is published from this Studio.
 */
function MeCard({ coverProfile, look, palette, phone }: { coverProfile: Profile; look: LookCatalogEntry | undefined; palette: { label: string } | undefined; phone: PanelPhone }) {
  const profile = coverProfile;
  const place = usePlace();
  const data = profile.data as Record<string, unknown>;
  const key = coverKey(profile);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the cover depends on exactly what coverKey names
  const html = useMemo(() => publicCoverHtml(profile), [key]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fontsHref = useMemo(() => coverFontsHref(profile, phone.fonts), [key, phone.fonts]);
  const name = [data.firstName, data.lastName].filter((part): part is string => typeof part === "string" && part.trim() !== "").join(" ").trim();
  const slug = typeof data.slug === "string" && data.slug.trim() !== "" ? data.slug.trim() : "yourname";
  return (
    <div className="me-card" data-testid="me-card">
      <button type="button" className="me-cover" aria-label="Preview your page" onClick={(e) => phone.onPreview(e.currentTarget)}>
        <CoverArt html={html} className="me-art" fontsHref={fontsHref} />
      </button>
      <div className="me-text">
        <b className="me-name">{name || "Your name"}</b>
        <span className="me-look">{look ? `${look.name}${palette ? ` · ${palette.label}` : ""}` : ""}</span>
        <span className="me-url">athlesite.com/{slug}</span>
        <small className="me-note">{place === "app" ? "Private draft · only you can see it" : "Private draft · not published"}</small>
      </div>
    </div>
  );
}

function Home({ state, coverProfile, catalog, commit, go, dispatch, phone }: { state: ShellState; coverProfile: Profile; catalog: LookCatalogEntry[]; commit: Commit; go: (screen: ShellState["screen"]) => void; dispatch: (action: Action) => void; phone: PanelPhone }) {
  // Session-only: dismissing it, or checking the public page, quiets it until the page is reopened.
  const [quiet, setQuiet] = useState(false);
  const [checked, setChecked] = useState(false);
  const step = nextStep(state.profile);
  const look = lookOf(state.profile, catalog);
  const palette = palettesOf(look, state.profile);
  const type = look?.types.find((t) => t.id === state.profile.design.type) ?? look?.types[0];
  const order = editorOrder(state.profile, look?.order ?? []);
  const hidden = hiddenOf(state.profile);
  const place = usePlace();
  const live = useRef<HTMLParagraphElement>(null);
  const say = (text: string) => { if (live.current) live.current.textContent = text; };
  const row = (key: string, fixed: boolean, index: number) => {
    const name = SECTION_LABELS[key] ?? key;
    const isHidden = hidden.includes(key);
    const onlyMe = privateSections().includes(key);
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
          <span className="sec-status">{place === "app" && editorIn(place, key, state.profile.data.sport) === null ? "Not in the pilot yet" : sectionStatus(key, state.profile)}</span>
        </button>
        {fixed ? null : (
          <button
            type="button" className="icon-btn eye" aria-pressed={isHidden}
            aria-label={onlyMe ? `${isHidden ? "Show" : "Hide"} ${name} in Edit only` : isHidden ? `Show ${name} on your page` : `Hide ${name} from your page`}
            title={onlyMe ? (isHidden ? "Show in Edit" : "Hide in Edit") : undefined}
            onClick={() => { commit((p) => toggleSection(p, key), "sections"); say(onlyMe ? `${name} ${isHidden ? "shown in" : "hidden from"} your editing preview` : `${name} ${isHidden ? "shown on" : "hidden from"} your page`); }}
          >
            <Icon d={isHidden ? ICONS.eyeOff : ICONS.eyeOn} />
          </button>
        )}
      </li>
    );
  };
  const showNext = !quiet && !(checked && step.section === null);
  return (
    <Screen>
      {phone.on ? <MeCard coverProfile={coverProfile} look={look} palette={palette} phone={phone} /> : null}
      {showNext ? (
        <aside className="next-edit" aria-label="Next step">
          <div>
            <small>{step.section ? "Suggested next step" : "Before you share"}</small>
            <button
              type="button" className="next-task"
              onClick={() => {
                if (step.section === null) { setChecked(true); dispatch({ type: "view", view: "visitor" }); return; }
                go(`section:${step.section}` as ShellState["screen"]);
                // Put the cursor where the step is (the screen has just been asked for, so wait for it to exist).
                const target = step.field === "data.sport" ? '[data-fieldkey="data.sport"] :is(select,input)' : step.field === "data.bio" ? '[data-fieldkey="data.bio"] textarea' : step.section === "film" ? '#panel input[placeholder^="https"], #panel .add-row' : null;
                if (target) requestAnimationFrame(() => document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true }));
              }}
            >{step.text}{"  →"}</button>
          </div>
          <button type="button" className="next-hide" aria-label="Dismiss next step" onClick={() => setQuiet(true)}>×</button>
        </aside>
      ) : null}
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
/** Willy's explanations (design-v1.4 `panel.js`: Calm and Off both skip the opening). A visitor's own "reduce motion" setting always wins. */
export const MOTION_NOTES: Record<string, string> = {
  full: "Everything moves: the opening, fade-ins and each look’s scroll moments.",
  calm: "Things fade in, nothing moves: no opening, no sliding or zooming, no scroll effects, no moving tickers.",
  off: "Nothing moves at all, and there’s no opening. Visitors who ask their phone for less motion always get this.",
};

/** design-v1.10: what each look is, in a line, under its cover. */
const LOOK_LINES: Record<string, string> = {
  cinematic: "Full photo, film first",
  editorial: "Magazine spread, story first",
  highlight: "Oversized initials and bold color",
  portrait: "A quiet portrait with room to breathe",
  prospect: "Position and measurements up front",
};

function Design({ state, coverProfile, catalog, commit, play, fonts }: { state: ShellState; coverProfile: Profile; catalog: LookCatalogEntry[]; commit: Commit; play: () => void; fonts: "fallback" | "google" }) {
  const look = lookOf(state.profile, catalog);
  const design = state.profile.design;
  const motion = typeof design.motion === "string" && design.motion in MOTION_NOTES ? design.motion : "full";
  // Only Full motion has an opening: Calm and Off both skip it (design-v1.4 B08), and the panel says why.
  const fullMotion = motion === "full";
  const last = String(state.profile.data.lastName || state.profile.data.firstName || "Name");
  // The five covers: this athlete's own public cover in each look (design-v1.10 A3). Drawn again only when what a cover is
  // drawn from changes, and only ever from the public projection.
  const coverId = coverKey(coverProfile);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the covers depend on exactly what coverKey names
  const covers = useMemo(() => Object.fromEntries(catalog.map((l) => [l.id, { html: lookCoverHtml(coverProfile, l), fonts: coverFontsHref(coverProfile, fonts, l) }])), [coverId, catalog, fonts]);
  return (
    <Screen>
      <Block title="Your five looks" hint="Public covers with your photo and name. Choose one to see the whole page.">
        <Cards
          label="Look" className="look-cards" value={String(design.look)}
          // One undo step per look, even when looks are tried quickly (design-v1.10): no merge key.
          onPick={(id) => { const next = catalog.find((l) => l.id === id); if (next) commit((p) => chooseLook(p, next), null); }}
          items={catalog.map((l) => ({
            id: l.id,
            node: (<><CoverArt html={covers[l.id]?.html ?? ""} className="own-cover" fontsHref={covers[l.id]?.fonts} /><span className="look-name">{l.name}</span><span className="look-line">{LOOK_LINES[l.id] ?? l.line}</span><span className="look-dots" aria-hidden="true">{l.palettes.map((p) => <i key={p.id} style={{ background: p.accent }} />)}</span></>),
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
        <Switch label="Play the opening when someone visits" checked={design.intro !== false && fullMotion} disabled={!fullMotion} onToggle={(on) => commit((p) => { p.design.intro = on; }, "intro")} />
        <button type="button" className="btn" disabled={!fullMotion} onClick={play}><Icon d={ICONS.play} solid />Play it now</button>
        <p className="hint" data-testid="intro-note" hidden={fullMotion}>Motion is set to Calm or Off, so there’s no opening. Choose Full to have one.</p>
      </Block>
      <Block title="Motion" hint="How much your page moves for visitors.">
        <Seg label="Motion" value={motion} items={MOTION} onPick={(id) => commit((p) => { p.design.motion = id; }, "motion")} />
        <p className="hint" data-testid="motion-note">{MOTION_NOTES[motion] ?? MOTION_NOTES.full}</p>
      </Block>
    </Screen>
  );
}

function SectionScreen({ state, catalog, commit, section, photo }: { photo?: PhotoPanel; state: ShellState; catalog: LookCatalogEntry[]; commit: Commit; section: string }) {
  const profile = state.profile;
  const place = usePlace();
  const spec = editorIn(place, section, profile.data.sport);
  const look = lookOf(profile, catalog);
  const hidden = hiddenOf(profile).includes(section);
  const layout = (profile.design.layout ?? {}) as Record<string, unknown>;
  const onField = (path: readonly string[], value: unknown) => commit((p) => setAt(p, path, value), path.join("."));
  const onList = (path: readonly string[], next: unknown[], key: string) => commit((p) => setAt(p, path, next), key);
  const onlyMe = privateSections().includes(section);
  // A cover that puts words over the photo darkens it so the words read; the athlete can turn that off (Willy's `panel.js`).
  // An empty choice, or another look's cover id, draws the look's first cover: that is the one shown as chosen. The saved
  // value is not rewritten by looking at it.
  const cover = look?.covers.find((c) => c.id === layout.cover) ?? look?.covers[0];
  const mirrorApplies = cover?.mirror === "always" || (cover?.mirror === "subject-left" && (!hasCoverPhoto(profile) || Number(profile.data.heroPhotoPositionX) < 0.45));
  const mirrorNote = !cover?.mirror ? "This cover has no left and right sides to swap."
    : !mirrorApplies ? "This cover puts text over your photo, so Mirror only applies when you stand on the left of it (it never covers you)."
    : "Swaps the photo and text sides on wider screens (phones stack the cover). Your photo itself is never flipped.";
  const hasPhoto = hasCoverPhoto(profile);
  const shadeNote = !hasPhoto ? "Add a cover photo first."
    : !cover?.shade ? "This cover keeps your words off the photo, so there’s nothing to darken."
    : layout.shade === false ? "Your photo shows as shot. Check that your name reads clearly over it, on a phone too."
    : "Keeps your words easy to read over a busy photo. Turn it off to show your photo as shot.";
  const videos = section === "film" ? asList(publicViewOf(profile).data.highlightLinks).length : 0;
  // design-v1.8 A2: the public draft, said plainly, apart from anything about the live page.
  const scope = onlyMe ? null
    : section === "cover" ? (place === "app" ? "Name, sport, position and photo can appear. Your school stays private." : "Name, sport, position, class and photo can appear. School, number and headline stay private.")
    : section === "details" ? hidden ? "Details is hidden, so your height and weight are off your whole page, cover included. Your hometown can still appear on the cover."
      : "Height, weight and hometown can appear, on the cover too. Hiding Details takes your height and weight off the whole page. Other fields stay private."
    : hidden ? "Hidden by you. Turn on visibility below to include this section."
    : section === "story" ? "Your bio appears as written. Leave out team names and contact details."
    : videos > 0 ? `${videos} ${videos === 1 ? "link with its title." : "links with their titles."} Posters stay private.`
    : section === "film" ? "No film yet. Add a valid link to include a video. Posters stay private."
    : null;
  return (
    <Screen>
      {scope ? <div className="coach-scope"><strong>What visitors can see</strong><span>{scope}</span></div> : null}
      {section === "cover" && photo ? <PhotoControl photo={photo} /> : null}
      {privateSections().includes(section) && (spec || place === "lab") ? (
        <p className="private-note"><span className="sec-lock">Private</span>Published pages don’t show this section yet. Build it now; only you see it for the time being.</p>
      ) : null}
      {spec ? (
        <>
          {spec.note ? <p className="hint" style={{ marginBottom: 12 }}>{spec.note}</p> : null}
          <div className="section-fields">
            {fieldRows(spec.items).map((row, i) => {
              const controls = row.map((item, j) =>
                "fields" in item
                  ? <ListControl key={j} spec={item as ListSpec} profile={profile} onList={onList} newId={state.newId} reserved={knownFilmIds(state)} />
                  : <FieldControl key={j} field={item as Field} profile={profile} onChange={onField} />
              );
              return row.length > 1 ? <div className="field-row" key={i}>{controls}</div> : <Fragment key={i}>{controls}</Fragment>;
            })}
          </div>
        </>
      ) : (
        <p className="hint" data-testid="section-later">
          {place === "app" ? "This section isn’t part of the pilot yet. There’s nothing to fill in, and it stays off your page." : "This section is not editable in the shell yet. What it holds is kept and still shown on your page."}
        </p>
      )}
      {section === "cover" ? (
        <Block title="Cover layout">
          <Seg label="Cover layout" wrap value={cover?.id ?? ""} items={look?.covers ?? []} onPick={(id) => commit((p) => { p.design.layout = { ...(p.design.layout as object), cover: id }; }, "cover-layout")} />
          <Switch label="Mirror: swap the sides" checked={layout.mirror === true} disabled={!cover?.mirror} onToggle={(on) => commit((p) => { p.design.layout = { ...(p.design.layout as object), mirror: on }; }, "mirror")} />
          <p className="hint" data-testid="mirror-note">{mirrorNote}</p>
          <Switch label="Darken the photo behind your words" checked={layout.shade !== false} disabled={!hasPhoto || !cover?.shade} onToggle={(on) => commit((p) => { p.design.layout = { ...(p.design.layout as object), shade: on }; }, "shade")} />
          <p className="hint" data-testid="shade-note">{shadeNote}</p>
        </Block>
      ) : (
        <Block title="On your page">
          <Switch label={onlyMe ? "Show in Edit" : "Show on my page"} checked={!hidden} onToggle={() => commit((p) => toggleSection(p, section), "sections")} />
          <p className="hint">
            {onlyMe ? "This changes your editing preview only. This section stays private."
              : section === "film" && !hidden ? (videos > 0 ? "Only videos with accepted links appear." : "No public video links yet.")
              : hidden ? "Hidden from visitors." : sectionHasContent(section, profile) ? "Visitors see this section." : "Empty, so it’s not on your page yet."}
          </p>
        </Block>
      )}
      {place === "app" || EDITED_SECTIONS.includes(section as (typeof EDITED_SECTIONS)[number]) ? null : (
        <p className="later"><span>Next step</span>{NOT_IN_SHELL[2]}.</p>
      )}
    </Screen>
  );
}

export function Panel({ state, catalog, commit, dispatch, fonts = "fallback", phone = false, onPreview, coverProfile, photo }: { state: ShellState; catalog: LookCatalogEntry[]; commit: Commit; dispatch: (action: Action) => void; fonts?: "fallback" | "google"; /** Phones with the dock: My page opens on the athlete's own cover card. */ phone?: boolean; onPreview?: (from: HTMLElement | null) => void; /** The profile the cards are drawn from: the same, with the photo's preview copy as its picture. */ coverProfile?: Profile; /** Connected only: the draft photo controls and what they say. */ photo?: PhotoPanel }) {
  const { screen } = state;
  const place = usePlace();
  const section = screen.startsWith("section:") ? screen.slice(8) : null;
  const title = screen === "home" ? "Your page" : screen === "design" ? "Design" : (editorIn(place, section ?? "", state.profile.data.sport)?.title ?? SECTION_LABELS[section ?? ""] ?? "Section");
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
  const look = lookOf(state.profile, catalog);
  const jumpTo = (dest: string) => { if (dest) go((dest === "design" ? "design" : dest) as ShellState["screen"]); };
  // design-v1.8 A4: a still page (Calm or Off) gets still tools: no sliding between screens.
  const still = state.profile.design.motion === "calm" || state.profile.design.motion === "off";
  return (
    <aside className={"panel" + (still ? " still-tools" : "")} id="panel" aria-label="Tools" data-sheet={state.sheet}>
      {/* design-v1.8 A4: the three heights are buttons, so nobody has to drag (a tap alternative is an accessibility requirement). */}
      <div className="sheet-tools">
        <button
          type="button" className="sheet-handle" aria-label={state.sheet === "full" ? "Show fewer tools" : "Show more tools"} aria-expanded={state.sheet !== "peek"}
          onClick={() => dispatch({ type: "sheet", sheet: state.sheet === "peek" ? "half" : state.sheet === "half" ? "full" : "peek" })}
        ><span aria-hidden="true" /><b>Tools</b></button>
        {([["peek", "Peek", "Lower tools"], ["half", "Split", "Split preview and tools"], ["full", "Full", "Expand tools"]] as const).map(([id, label, name]) => (
          <button key={id} type="button" aria-label={name} aria-pressed={state.sheet === id} onClick={() => dispatch({ type: "sheet", sheet: id })}>{label}</button>
        ))}
      </div>
      <div className="panel-inner">
        <div className="panel-head">
          <button type="button" className="icon-btn back" aria-label="Back to all sections" hidden={screen === "home"} onClick={() => go("home")}><Icon d={ICONS.back} /></button>
          <div className="panel-title"><small>{kicker}</small><h2 tabIndex={-1} ref={titleRef}>{title}</h2></div>
          {/* design-v1.8 A4: move between tools without losing the sheet's height. */}
          <select className="tool-jump" aria-label="Jump to another section" hidden={screen === "home"} value="" onChange={(e) => jumpTo(e.target.value)}>
            <option value="">Jump to…</option>
            <option value="design">Design</option>
            {["cover", ...editorOrder(state.profile, look?.order ?? [])].map((k) => <option key={k} value={`section:${k}`}>{k === "cover" ? "Cover" : SECTION_LABELS[k] ?? k}</option>)}
          </select>
        </div>
        <div className="panel-screens" ref={screens}>
          {screen === "home" ? <Home state={state} coverProfile={coverProfile ?? state.profile} catalog={catalog} commit={commit} go={go} dispatch={dispatch} phone={{ on: phone, fonts, onPreview: onPreview ?? (() => dispatch({ type: "view", view: "visitor" })) }} /> : null}
          {screen === "design" ? <Design state={state} coverProfile={coverProfile ?? state.profile} catalog={catalog} commit={commit} play={() => dispatch({ type: "play" })} fonts={fonts} /> : null}
          {section ? <SectionScreen state={state} catalog={catalog} commit={commit} section={section} photo={photo} /> : null}
        </div>
      </div>
    </aside>
  );
}
