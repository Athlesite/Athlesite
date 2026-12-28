"use client";

/**
 * First-time steps for an invited adult: confirm you are 18 or older, then make the first private
 * draft.
 *
 * It decides nothing. What the account may do is the database's answer (the editor's `participation`, read from
 * `participation_status`): this panel shows the step that answer names and no other, and every action goes through the
 * existing path:
 *   - "absent" (invited, not yet attested): the existing age question, then the existing adult statement and its one
 *     explicit button (`AdultAcceptancePanel`, `initialize_adult_participation`). Afterwards the editor reads the status
 *     again; nothing here assumes the attestation worked.
 *   - "adult_approved": a form for the few fields a first draft needs, sent by the editor's own `create()`. The form is not
 *     rendered for any other status, and the database refuses an ineligible create whatever the browser shows.
 *   - "not_invited", a minor's status, revoked, expired, unknown: nothing to do here. The cover's words say why, and no
 *     form or attestation is offered (an invitation cannot be bypassed by submitting anything).
 *   - an unconfirmed create: the editor's own check. It is never sent again by itself.
 *
 * It holds no draft data and is given none: only what the athlete types into its own form, which it hands to the editor.
 */

import { useState } from "react";

import { AdultAcceptancePanel } from "@/components/participation/AdultAcceptancePanel";
import { AgeBlocked } from "@/components/onboarding/steps/AgeBlocked";
import { AgeGateStep } from "@/components/onboarding/steps/AgeGateStep";
import { isBlockedFromOnboarding, type AgeEligibility } from "@/lib/age-eligibility";
import { isReservedSlug, isValidSlugFormat, slugify } from "@/lib/athlete-profile";
import type { StudioAdapterView } from "@/lib/studio-draft-adapter";
import type { InitializeAdultParticipationResult } from "@/lib/participation";
import { sportChoices } from "@/lib/studio-render/sections";

/** The editor's own views, reached through the adapter (the draft layer is imported only by the files that are part of it). */
type DraftView = StudioAdapterView["draft"];
type CreateProblem = NonNullable<Extract<DraftView, { status: "no-draft" }>["problem"]>;

type Initialize = (attestationVersion: string, termsVersion: string, privacyVersion: string) => Promise<InitializeAdultParticipationResult>;

/** Plain names for the fields a first draft asks for. Nothing typed is ever repeated back in a message. */
const FIELD_WORDS: Record<string, string> = { first_name: "first name", last_name: "last name", sport: "sport", slug: "link name" };

/** What went wrong with a create, in words that repeat nothing typed. */
export function createProblemWords(problem: CreateProblem): string {
  switch (problem.kind) {
    case "invalid": {
      const names = [...new Set(problem.violations.map((v) => FIELD_WORDS[v.field.split(".")[0]] ?? "a detail"))];
      return `These weren’t accepted: ${names.join(", ")}. Nothing was made.`;
    }
    case "username-taken":
      return "That link name is taken. Try another. Nothing was made.";
    case "not-eligible":
      return "This account can’t make a page right now. Nothing was made.";
    case "offline":
      return "Couldn’t reach the server. Nothing was made. You can try again.";
    case "not-available":
      return "Making a draft isn’t available on this server. Nothing was made.";
    case "not-confirmed":
      return "The answer never arrived, and no draft is there. Making it again is safe; it only goes out when you choose.";
    case "not-sent":
      return "That didn’t go out. Nothing was made.";
  }
}

function FirstDraftForm({ draft }: { draft: Extract<DraftView, { status: "no-draft" }> }) {
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [sport, setSport] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const link = slugTouched ? slug : slugify(`${first} ${last}`);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    // The same rules the database applies, said before anything is sent. The database still decides.
    if (first.trim() === "") return setMessage("Add your first name.");
    if (sport === "") return setMessage("Choose your sport.");
    if (!isValidSlugFormat(link) || link.length < 3) return setMessage("Choose a link name of 3 to 30 letters, numbers or hyphens.");
    if (isReservedSlug(link)) return setMessage("That link name is reserved. Try another.");
    setMessage("");
    setBusy(true);
    try {
      draft.edit({ first_name: first.trim(), last_name: last.trim(), sport, slug: link });
      await draft.create();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="studio-card" data-testid="first-draft-form" onSubmit={(event) => void submit(event)} autoComplete="off">
      <h2>Start your page <small>private draft · only you can see it</small></h2>
      <label htmlFor="fd-first">First name</label>
      <input id="fd-first" value={first} onChange={(e) => setFirst(e.target.value)} maxLength={60} autoCapitalize="words" spellCheck={false} required />
      <label htmlFor="fd-last">Last name</label>
      <input id="fd-last" value={last} onChange={(e) => setLast(e.target.value)} maxLength={60} autoCapitalize="words" spellCheck={false} />
      <label htmlFor="fd-sport">Sport</label>
      <select id="fd-sport" value={sport} onChange={(e) => setSport(e.target.value)} required>
        <option value="">Choose…</option>
        {sportChoices().map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
      <label htmlFor="fd-slug">Link name</label>
      <input id="fd-slug" value={link} onChange={(e) => { setSlug(slugify(e.target.value)); setSlugTouched(true); }} maxLength={30} autoCapitalize="none" spellCheck={false} required aria-describedby="fd-slug-note" />
      <p id="fd-slug-note" className="studio-card-hint">athlesite.com/{link || "yourname"} · it is only reserved for you; nothing is published.</p>
      <button type="submit" disabled={busy}>{busy ? "Making your draft…" : "Make my draft"}</button>
      <p className="studio-card-message" role="alert" aria-live="assertive">{message || (draft.problem ? createProblemWords(draft.problem) : "")}</p>
    </form>
  );
}

/** The reused app components are made for the app's dark surface; on the Studio's light page they sit on that surface. */
export function OnAppSurface({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl bg-background text-foreground" data-testid="app-surface" style={{ marginTop: 12, textAlign: "left" }}>{children}</div>;
}

function Steps({ draft, initializeAdult, onAccepted, onLeave }: { draft: DraftView; initializeAdult: Initialize; /** The attestation returned: the editor reads the account's status again. Nothing assumes it worked. */ onAccepted: () => void; onLeave: () => void }) {
  const [age, setAge] = useState<AgeEligibility | null>(null);
  const [done, setDone] = useState(false);

  switch (draft.status) {
    case "no-draft": {
      if (draft.participation === "adult_approved") return <FirstDraftForm draft={draft} />;
      if (draft.participation !== "absent") return null;
      if (done) return <p role="status" data-testid="onboarding-checking">Checking with the server…</p>;
      if (age !== null && isBlockedFromOnboarding(age)) return <OnAppSurface><AgeBlocked reason={age} /></OnAppSurface>;
      if (age === "adult") {
        return (
          <div data-testid="adult-acceptance">
            <OnAppSurface><AdultAcceptancePanel initialize={initializeAdult} onResolved={() => { setDone(true); onAccepted(); }} /></OnAppSurface>
          </div>
        );
      }
      return <OnAppSurface><AgeGateStep onResolved={setAge} onBack={onLeave} /></OnAppSurface>;
    }
    case "create-unconfirmed":
      return (
        <div className="studio-card" data-testid="create-unconfirmed">
          <p>Check the server before making another. It never goes out again by itself.</p>
          <button type="button" onClick={() => void draft.check()}>Check again</button>
        </div>
      );
    case "draft-exists":
      return (
        <div className="studio-card" data-testid="draft-exists">
          <button type="button" onClick={() => draft.open()}>Open my draft</button>
        </div>
      );
    default:
      return null;
  }
}

/** The statuses in which this panel has something to show for one account. Any other status ends what it was holding. */
const ONBOARDING_STATUSES: ReadonlySet<DraftView["status"]> = new Set(["no-draft", "creating", "create-unconfirmed", "draft-exists"]);

/**
 * What the athlete has answered here (their age, that they confirmed) belongs to one account's pass through these steps.
 * Whenever the editor shows anything else (signed out, another account, opening, unreachable) or the identity epoch moves,
 * it is dropped: nobody inherits another account's answer, and no step is skipped because someone else took it.
 */
export function OnboardingPanel({ draft, identity, initializeAdult, onAccepted, onLeave }: { draft: DraftView; identity: string | number; initializeAdult: Initialize; onAccepted: () => void; onLeave: () => void }) {
  const [generation, setGeneration] = useState(0);
  const [lastStatus, setLastStatus] = useState(draft.status);
  const [lastIdentity, setLastIdentity] = useState(identity);
  if (lastStatus !== draft.status || lastIdentity !== identity) {
    setLastStatus(draft.status);
    setLastIdentity(identity);
    if (!ONBOARDING_STATUSES.has(draft.status) || lastIdentity !== identity) setGeneration((g) => g + 1);
  }
  return <Steps key={generation} draft={draft} initializeAdult={initializeAdult} onAccepted={onAccepted} onLeave={onLeave} />;
}
