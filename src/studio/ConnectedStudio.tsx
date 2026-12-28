"use client";

/**
 * The Studio over one signed-in connection and its one private draft: what the app and the lab share. Identity, account switching,
 * session loss and conflicts are the editor's and the adapter's, unchanged. This adds signing in, the first steps, photos,
 * publishing and signing out around them. The connection is made by whoever mounts it, and disposed there.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";

import type { StudioConnection } from "@/studio/connection";
import { createDraftPhotoScope, type PhotoPreparer } from "@/studio/draft-photos";
import { LiveNow } from "@/studio/shell/PublishParts";
import type { StudioPlace } from "@/studio/shell/place";
import { createPublishing, type PublishPort } from "@/studio/shell/publishing";
import { usePublishing } from "@/studio/shell/use-publishing";
import { OnboardingPanel } from "@/studio/OnboardingPanel";
import type { RenderFn } from "@/studio/shell/preview";
import { StudioShell } from "@/studio/shell/StudioShell";
import { useStudioDraft } from "@/studio/shell/use-studio-draft";
import type { PreviewMaker } from "@/lib/draft-media";
import type { StudioDraftAdapter } from "@/lib/studio-draft-adapter";
import type { SignOutTicket } from "@/lib/draft-editor";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import type { Profile } from "@/lib/studio-render/sections";

/** A Studio field's name in plain words: "firstName" is "first name", "film links" stays as it is. */
const plainName = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._]/g, " ").toLowerCase();

/** What signing out would lose, named as plainly as the editor's own list allows (never a guess when it names nothing). */
export function unsavedSentence(items: string[]): string {
  const names = items.map(plainName);
  const list = names.length <= 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return names.length > 0
    ? `You have unsaved changes to your ${list}. If you sign out now, they’ll be discarded.`
    : "You have changes that are not saved. If you sign out now, they’ll be discarded.";
}

/** What the account control knows. */
export type AccountState = {
  signedIn: boolean;
  signedOut: boolean;
  /** From the confirmed sign-out until the session is definitively gone or definitively not. */
  leaving: boolean;
  signOutProblem: string;
  refusal: string;
  signOut: () => void;
  /** The page that is up, with the way to take it down, while the Studio itself is not shown. */
  live: ReactNode;
};
/** `focusRef`: the button that gets the focus back when the sign-out question is put away. */
export type AccountProps = { state: AccountState; focusRef: RefObject<HTMLButtonElement | null> };

export type ConnectedStudioProps = {
  connection: StudioConnection;
  adapter: StudioDraftAdapter;
  base: Profile;
  catalog: LookCatalogEntry[];
  fonts?: "fallback" | "google";
  preview: PreviewMaker;
  /** Gets a chosen photo ready to send. */
  prepare?: PhotoPreparer;
  render?: RenderFn;
  publishPort: (connection: StudioConnection) => PublishPort;
  /** For tests: when a publish whose answer was lost is asked about again. */
  publishRecheckMs?: readonly number[];
  place?: StudioPlace;
  signIn: (label: "Sign in" | "Sign in again", recheck: () => void) => ReactNode;
  /** In the app it stands in the Studio's bar; in the lab beside the Studio. */
  Account: ComponentType<AccountProps>;
};

export function ConnectedStudio({ connection, adapter, base, catalog, fonts, preview, prepare, render, publishPort, publishRecheckMs, place = "lab", signIn, Account }: ConnectedStudioProps) {
  // One source per connection: it makes a photo scope for the signed-in athlete (read from the session, never typed in) when asked.
  const photos = useMemo(() => ({
    open: async () => {
      const ownerId = await connection.ownerId();
      return ownerId ? createDraftPhotoScope({ transport: connection.media, ownerId, preview, prepare }) : null;
    },
  }), [connection, preview, prepare]);
  const view = useStudioDraft(adapter);
  const [ticket, setTicket] = useState<SignOutTicket | null>(null);
  const status = view?.draft.status;
  const signedOut = status === "signed-out";
  // Said in the athlete's own words (the Studio's names for fields), so the choice names what it would lose.
  const discarding = view
    ? [...new Set([...view.status.pending.filter((name) => !(name === "highlightLinks" && view.status.issues.length > 0)).map((name) => (name === "highlightLinks" ? "film links" : name)), ...view.status.notStored, ...view.status.issues.map((issue) => issue.split(":")[0])])]
    : [];
  // Publishing belongs to one sign-in of one account, as photos do. Anything known of it goes with the sign-in.
  const publishing = useMemo(() => createPublishing(publishPort(connection), publishRecheckMs), [connection, publishPort, publishRecheckMs]);
  const published = usePublishing(publishing);
  const account = view && status !== "signed-out" && status !== "account-changed" && status !== "loading" ? String(view.epoch) : null;
  const loading = status === "loading";
  useEffect(() => { if (!loading) publishing.belongTo(account); }, [publishing, account, loading]);
  useEffect(() => () => publishing.belongTo(null), [publishing]);
  const signedIn = status === "ready" || status === "no-draft" || status === "creating" || status === "create-unconfirmed" || status === "draft-exists";

  const [signOutProblem, setSignOutProblem] = useState("");
  const [refusal, setRefusal] = useState("");
  const [leaving, setLeaving] = useState(false);

  const finish = useCallback(async () => {
    setTicket(null);
    setSignOutProblem("");
    try {
      const result = await connection.signOut();
      if (!result.ok) {
        // Never a "signed out" message for a session that is still here. The editor has already dropped the draft for the
        // sign-out and shows nothing private until the next sign-in report, so the way back is to reload the page, which
        // restores the session that is still held. Said plainly.
        setSignOutProblem("Couldn’t end the session in this tab. You may still be signed in. Reload the page to continue.");
      }
    } finally {
      setLeaving(false);
    }
  }, [connection]);

  /**
   * Confirms the editor's own sign-out check. `leaving` is set BEFORE the editor is asked, so there is no moment in which the
   * editor has hidden the draft for the sign-out and the sign-in form could appear while the logout is still resolving. The
   * editor may refuse (the account changed since the check, or it was asked again): nothing is then discarded or signed out,
   * and the refusal is said, never swallowed.
   */
  const confirmSignOut = async (ticket: SignOutTicket, options?: { discard?: boolean }) => {
    setRefusal("");
    setLeaving(true);
    if (!ticket.confirm(options)) {
      setLeaving(false);
      setTicket(null);
      setRefusal("Sign-out did not go ahead, and nothing was discarded. Check which account is shown, then try again.");
      return;
    }
    await finish();
  };

  // The editor's own sign-out check first: what is waiting is sent, and what cannot be is asked about, never dropped.
  const signOut = async () => {
    setRefusal("");
    const asked = await adapter.prepareSignOut();
    if (asked.check === "clean" || asked.check === "not-verified") {
      await confirmSignOut(asked);
      return;
    }
    setTicket(asked);
  };

  // The safe choice takes focus when the question appears, and gets it back when the question is put away.
  const keepRef = useRef<HTMLButtonElement>(null);
  const focusRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ticket) keepRef.current?.focus();
  }, [ticket]);
  const keepEditing = () => {
    setTicket(null);
    requestAnimationFrame(() => focusRef.current?.focus());
  };

  const notice = signOutProblem
    ? { title: "The session was not ended", detail: signOutProblem }
    : leaving
      ? { title: "Signing out…", detail: "Ending the session. Signing in is possible again when this is done.", busy: true }
      : undefined;
  // Taking a page down needs no draft and no eligibility: it is offered here whenever the Studio itself is not shown.
  const live = account !== null && published && status !== "ready" && !leaving ? <LiveNow snap={published} publishing={publishing} /> : null;
  const chrome = <Account state={{ signedIn, signedOut, leaving, signOutProblem, refusal, signOut: () => void signOut(), live }} focusRef={focusRef} />;
  const app = place === "app";
  const cover = notice ? null
    : signedOut ? signIn(view?.status.signInLabel ?? "Sign in", () => void adapter.recheck())
    : view && !leaving ? <><OnboardingPanel draft={view.draft} identity={view.epoch} initializeAdult={connection.initializeAdult} onAccepted={() => adapter.reload()} onLeave={() => void signOut()} />{app ? live : null}</> : null;

  return (
    <>
      <StudioShell athletes={[]} athlete={place} profile={base} catalog={catalog} fonts={fonts} connection={{ adapter }} photos={photos} publishing={publishing} render={render} place={place} account={app ? chrome : undefined} coverSlot={cover} coverNotice={notice} />
      {app ? null : chrome}
      {ticket ? (
        <div className="studio-card studio-confirm" role="alertdialog" aria-modal="true" aria-labelledby="studio-confirm-title" aria-describedby="studio-confirm-detail" data-testid="studio-confirm" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); keepEditing(); } }}>
          <h2 id="studio-confirm-title">Sign out without saving?</h2>
          <p id="studio-confirm-detail" data-testid="studio-confirm-detail">
            {ticket.check === "unconfirmed" ? "A change was sent and no answer came back, so it may or may not be stored. " : ""}
            {unsavedSentence(discarding)}
          </p>
          <div className="studio-confirm-actions">
            <button type="button" className="studio-keep" data-testid="studio-keep" ref={keepRef} onClick={keepEditing}>Keep editing</button>
            <button type="button" className="studio-discard" data-testid="studio-discard" onClick={() => void confirmSignOut(ticket, { discard: true })}>Discard and sign out</button>
          </div>
        </div>
      ) : null}
    </>
  );
}
