"use client";

/**
 * The Studio's controls, in React, using the approved class names so Willy's stylesheet styles
 * them unchanged (`studio.css`, scoped under `.studio-root`).
 *
 * Ported from `src/studio/panel.js` (Seg, Cards, Switch, Block) and `src/studio/fields.js` (Text,
 * Select, List). Not ported: the pill's slide is done with a measured transform (as Willy's
 * does), but screen slides, drag-to-reorder and the "is-new" entrance are not (U3).
 */

import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { getAt } from "@/studio/shell/model";
import type { Field, ListSpec } from "@/studio/shell/editors";
import { hiddenOf, linkIn, type Profile } from "@/lib/studio-render/sections";
import { linkProblem } from "@/lib/studio-link-check";
import { freshFilmId, isFilmId, type IdGenerator } from "@/lib/studio-film-id";

export function Icon({ d, solid = false }: { d: string; solid?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={solid ? "solid" : undefined}>
      <path d={d} />
    </svg>
  );
}

export const ICONS = {
  back: "M15 5l-7 7 7 7",
  go: "M9 5l7 7-7 7",
  play: "M8 5v14l11-7z",
  undo: "M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  remove: "M6 6l12 12M18 6L6 18",
  add: "M12 5v14M5 12h14",
  eyeOn: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  eyeOff: "M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.3 6.4C3.7 8.1 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 4.1-.9",
} as const;

export function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="block">
      <header>
        <h3>{title}</h3>
        {hint ? <p>{hint}</p> : null}
      </header>
      <div className="block-body">{children}</div>
    </section>
  );
}

/** Arrow keys move through a radio group, like native radios. */
function radioKeys(event: React.KeyboardEvent<HTMLElement>) {
  const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  if (!(event.key in keys)) return;
  const group = event.currentTarget;
  const items = [...group.querySelectorAll<HTMLElement>("[role=radio]:not(:disabled)")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  const next = items[(at + keys[event.key] + items.length) % items.length];
  next.focus();
  next.click();
}

/** `icon`: a path drawn instead of the words, which stay as the choice's name for screen readers and on hover. */
export type Choice = { id: string; label: string; short?: string; icon?: string };

/** Segmented choice with a pill that slides under the selected option. */
export function Seg({ label, value, items, onPick, wrap = false }: { label: string; value: string; items: Choice[]; onPick: (id: string) => void; wrap?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const selected = root.current?.querySelector<HTMLElement>("[aria-checked=true]");
      if (!selected || selected.offsetWidth === 0) return; // not laid out (hidden): measured again when it is shown
      const next = { x: selected.offsetLeft, y: selected.offsetTop, w: selected.offsetWidth, h: selected.offsetHeight };
      setPill((was) => (was && was.x === next.x && was.y === next.y && was.w === next.w && was.h === next.h ? was : next));
    };
    measure();
    // A switch that starts hidden (the size switch above the page, shown only in visitor view on a phone) has no size when
    // it mounts, so its pill was measured as nothing and the selected label, which is white, sat on the pale bar. It is
    // measured again whenever the switch gets a size.
    const box = root.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [value, items.length]);
  return (
    <div className={"seg" + (wrap ? " seg-wrap" : "") + (items.some((i) => i.icon) ? " seg-icons" : "")} role="radiogroup" aria-label={label} ref={root} onKeyDown={radioKeys}>
      <span
        className="pill"
        aria-hidden="true"
        style={pill ? { transform: `translate(${pill.x}px, ${pill.y}px)`, width: pill.w, height: pill.h } : { display: "none" }}
      />
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="radio"
          aria-checked={item.id === value}
          tabIndex={item.id === value || (!items.some((i) => i.id === value) && item === items[0]) ? 0 : -1}
          title={item.icon ? `${item.label} size` : undefined}
          onClick={() => onPick(item.id)}
        >
          {item.icon ? (<><Icon d={item.icon} /><span className="sr-only">{item.label}</span></>) : item.short ? (<><span className="seg-long">{item.label}</span><span className="seg-short">{item.short}</span></>) : item.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ label, checked, onToggle, disabled }: { label: string; checked: boolean; onToggle: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onToggle(!checked)}>
      <span className="switch-label">{label}</span>
      <span className="switch-track" aria-hidden="true"><span /></span>
    </button>
  );
}

/** A list of option cards (looks, fonts, palettes). */
export function Cards({ label, className, value, items, onPick }: { label: string; className: string; value: string; items: { id: string; node: ReactNode }[]; onPick: (id: string) => void }) {
  return (
    <div className={className} role="radiogroup" aria-label={label} onKeyDown={radioKeys}>
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="radio"
          aria-checked={item.id === value}
          tabIndex={item.id === value || (!items.some((x) => x.id === value) && i === 0) ? 0 : -1}
          style={{ ["--i" as string]: i }}
          onClick={() => onPick(item.id)}
        >
          {item.node}
        </button>
      ))}
    </div>
  );
}

/**
 * The fields (as `data.name` paths) whose text the draft refused, said beside each. Given only by the connected shell, from the
 * editor's own per-field report; it is empty whenever a failure is not about one field's content, so no field is ever blamed
 * for a general failure.
 */
export const RefusedFieldsContext = createContext<ReadonlySet<string>>(new Set());

export const REFUSED_FIELD_WORDS = "This didn’t save. Your text is still here.";

/** A textarea that is as tall as its text (never scrolling inside itself up to a cap set in CSS), and still resizable. */
function useGrow(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    box.style.height = "auto";
    // The border is not part of scrollHeight; box-sizing is border-box, so it is added back.
    const edge = box.offsetHeight - box.clientHeight;
    if (box.scrollHeight > 0) box.style.height = `${box.scrollHeight + edge}px`;
  }, [value]);
  return ref;
}

/** One textarea: grows with what is typed, in a field or in a row. */
function GrowingText({ value, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useGrow(value);
  return <textarea ref={ref} value={value} {...rest} />;
}

const NON_TEXT_LINK ="This link is not text the page can use, so it is not saved. Type it again, or leave it empty.";

const asText = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : "");

/** Puts just the link of a pasted message in the box (design-v1.13 `fields.js`). Any other paste is the browser's. */
function pasteLink(event: React.ClipboardEvent<HTMLInputElement>, set: (value: string) => void) {
  const text = event.clipboardData?.getData("text") ?? "";
  const link = linkIn(text);
  if (text === "" || link === text) return;
  event.preventDefault();
  const box = event.currentTarget;
  box.setRangeText(link, box.selectionStart ?? box.value.length, box.selectionEnd ?? box.value.length, "end");
  set(box.value);
}

/** One field bound to a path in the profile. */
/** design-v1.8 A2: fields in the Cover and Details screens that a published page never shows. */
const PRIVATE_FIELDS: ReadonlySet<string> = new Set(["data.jerseyNumber", "data.schoolOrTeam"]);

export function FieldControl({ field, profile, onChange }: { field: Field; profile: Profile; onChange: (path: readonly string[], value: unknown) => void }) {
  const id = useId();
  const refusedFields = useContext(RefusedFieldsContext);
  const value = getAt(profile, field.path);
  const key = field.path.join(".");
  if (field.kind === "switch") {
    return (
      <div className="field" data-fieldkey={key}>
        <Switch label={field.label} checked={value === true} onToggle={(on) => onChange(field.path, on)} />
      </div>
    );
  }
  const listId = field.suggestions && field.suggestions.length > 0 ? id + "-list" : undefined;
  const refused = refusedFields.has(key);
  const errId = id + "-err";
  const mark = refused ? { "aria-invalid": true as const, "aria-describedby": errId } : {};
  return (
    <div className={"field" + (field.short ? " is-short" : "") + (refused ? " is-invalid" : "")} data-fieldkey={key}>
      <label className="field-label" htmlFor={id}>{field.label}{PRIVATE_FIELDS.has(key) ? <> <span className="field-private">Private</span></> : null}</label>
      {field.kind === "textarea" ? (
        <GrowingText id={id} rows={5} maxLength={field.maxLength} value={asText(value)} onChange={(e) => onChange(field.path, e.target.value)} {...mark} />
      ) : field.kind === "select" ? (
        <select id={id} value={field.read ? field.read(profile) : asText(value)} disabled={field.disabled ? field.disabled(profile) : undefined} onChange={(e) => onChange(field.path, field.write ? field.write(profile, e.target.value) : e.target.value)}>
          {field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : field.kind === "number" ? (
        <input
          id={id} type="number" inputMode="numeric" min={0} value={asText(value)}
          onChange={(e) => onChange(field.path, e.target.value === "" ? null : Math.max(0, Math.min(1000, Number(e.target.value))))}
          {...mark}
        />
      ) : (
        <input id={id} type="text" maxLength={field.maxLength} list={listId} autoComplete="off" autoCapitalize={field.caps} spellCheck={field.caps ? false : undefined} value={asText(value)} onChange={(e) => onChange(field.path, e.target.value)} {...mark} />
      )}
      {refused ? <small className="field-error" id={errId} role="alert" data-testid="field-refused">{REFUSED_FIELD_WORDS}</small> : null}
      {listId ? <datalist id={listId}>{field.suggestions?.map((s) => <option key={s} value={s} />)}</datalist> : null}
      {field.note?.(asText(value)) ? <small className="field-hint" role="status" data-testid="field-note">{field.note(asText(value))}</small> : null}
      <small className="field-hint" hidden={!field.hint}>{field.hint ?? ""}</small>
    </div>
  );
}

/** Rows of fields: add, remove, move up and down. Nothing outside the listed keys is touched. */
export function ListControl({ spec, profile, onList, newId, reserved }: { spec: ListSpec; profile: Profile; onList: (path: readonly string[], next: unknown[], key: string) => void; newId: IdGenerator; reserved: ReadonlySet<string> }) {
  const base = useId();
  const raw = getAt(profile, spec.path);
  const rows: Record<string, unknown>[] = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const key = spec.path.join(".");
  /** A row's id keeps its place on screen when rows move; a missing or repeated one falls back to its position. */
  const ids = rows.map((r) => r.id);
  const keyOf = (row: Record<string, unknown>, i: number) => (isFilmId(row.id) && ids.indexOf(row.id) === ids.lastIndexOf(row.id) ? row.id : `row-${i}`);
  /**
   * Which boxes show their problem (Willy's `fields.js`): a problem appears once the athlete has left a
   * non-empty box, stays while they fix it, and goes the moment it is fixed. A box that is not being typed in
   * also shows it (a link that was already wrong when the page opened, or came back by Undo). Keyed by row and
   * field; rows moving, going or arriving reset it, so a message never sits on the wrong row.
   */
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const put = (next: unknown[], kind: string) => {
    if (kind !== "typing") setShown(new Set());
    onList(spec.path, next, key + ":" + kind);
  };
  return (
    <div className="list-field" data-fieldkey={key}>
      <div className="list-rows">
        {rows.map((row, i) => (
          <div className="list-row" role="group" aria-label={`${spec.itemName} ${i + 1}`} key={keyOf(row, i)}>
            <div className="row-fields">
              {spec.fixedItems && typeof row.src === "string" && /^assets\/img\/[A-Za-z0-9._\-/]+$/.test(row.src) && !row.src.includes("..") ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={"/studio-lab/" + row.src} alt="" width={64} height={64} style={{ objectFit: "cover", borderRadius: 8 }} />
              ) : null}
              {spec.fields.map((f) => {
                const id = `${base}-${i}-${f.key}`;
                const slot = `${i}:${f.key}`;
                const set = (value: string) => {
                  const copy = rows.map((r) => ({ ...r }));
                  copy[i] = { ...copy[i], [f.key]: value };
                  // Fixed: the message is gone, and only comes back after the athlete leaves the box again.
                  if (f.problem && !f.problem(value) && shown.has(slot)) setShown((s) => { const n = new Set(s); n.delete(slot); return n; });
                  onList(spec.path, copy, `${key}.${i}.${f.key}`);
                };
                const value = asText(row[f.key]);
                // A value that is not text at all (imported data) shows as an empty box: say so, or it looks like a cleared link.
                const raw = row[f.key];
                const nonText = f.problem !== undefined && raw !== undefined && typeof raw !== "string" && !(typeof raw === "number" && Number.isFinite(raw));
                const message = nonText ? NON_TEXT_LINK : f.problem ? f.problem(value) : "";
                const visible = message !== "" && (nonText || shown.has(slot) || focused !== slot);
                const errId = `${id}-err`;
                return (
                  <div className={"field" + (f.short ? " is-short" : "") + (f.wide ? " is-wide" : "") + (visible ? " is-invalid" : "")} key={f.key}>
                    <label className="field-label" htmlFor={id}>{f.label}</label>
                    {f.kind === "textarea" ? (
                      <GrowingText id={id} rows={3} maxLength={f.maxLength} value={value} onChange={(e) => set(e.target.value)} />
                    ) : (
                      <input
                        id={id} type="text" maxLength={f.maxLength} placeholder={f.placeholder} value={value} onChange={(e) => set(e.target.value)} autoComplete="off"
                        onPaste={f.link ? (e) => pasteLink(e, set) : undefined} autoCapitalize={f.link ? "none" : undefined}
                        inputMode={f.problem ? "url" : undefined} spellCheck={f.problem ? false : undefined}
                        aria-invalid={visible ? true : undefined} aria-describedby={visible ? errId : undefined}
                        onFocus={() => setFocused(slot)}
                        onBlur={() => {
                          setFocused((now) => (now === slot ? null : now));
                          if (f.problem && value.trim() !== "") setShown((s) => new Set(s).add(slot));
                        }}
                      />
                    )}
                    {f.problem ? <small className="field-error" id={errId} hidden={!visible}>{visible ? message : ""}</small> : null}
                  </div>
                );
              })}
            </div>
            {key === "data.highlightLinks" ? <p className="row-note" data-testid="film-row-note">{filmRowNote(row, hiddenOf(profile).includes("film"))}</p> : null}
            <div className="row-tools">
              <button type="button" className="icon-btn row-up" aria-label="Move up" disabled={i === 0} onClick={() => { const c = rows.slice(); [c[i - 1], c[i]] = [c[i], c[i - 1]]; put(c, "move"); }}><Icon d={ICONS.up} /></button>
              <button type="button" className="icon-btn row-down" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => { const c = rows.slice(); [c[i + 1], c[i]] = [c[i], c[i + 1]]; put(c, "move"); }}><Icon d={ICONS.down} /></button>
              {spec.fixedItems ? null : (
                <button type="button" className="icon-btn row-remove" aria-label="Remove" onClick={() => put(rows.filter((_, j) => j !== i), "remove")}><Icon d={ICONS.remove} /></button>
              )}
            </div>
          </div>
        ))}
      </div>
      <p className="list-empty" hidden={rows.length > 0}>{spec.empty}</p>
      {spec.fixedItems ? null : (
        <button type="button" className="btn add-row" disabled={rows.length >= spec.max} onClick={() => put([...rows, spec.identity ? { ...spec.blank(), id: freshFilmId(new Set([...reserved, ...ids.filter(isFilmId)]), newId) } : spec.blank()], "add")}>
          <Icon d={ICONS.add} />{spec.addLabel}
        </button>
      )}
    </div>
  );
}

/**
 * design-v1.8 A2: what a visitor gets from one video row. A row without a link is not public; a link the rule refuses is
 * explained under the link box instead; otherwise the row is in the public preview unless Film is hidden.
 */
function filmRowNote(row: Record<string, unknown>, filmHidden: boolean): string {
  const url = typeof row.url === "string" ? row.url.trim() : "";
  if (url === "") return "Needs a link to appear in public.";
  if (linkProblem(url) !== null) return "";
  return filmHidden ? "Hidden with Film." : "Included in public preview.";
}
