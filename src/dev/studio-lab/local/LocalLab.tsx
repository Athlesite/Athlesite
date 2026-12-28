"use client";

/**
 * The Studio lab signed in to the LOCAL backend with a password, over the B2 draft editor. LOCAL DEVELOPMENT ONLY.
 *
 * Made when this mounts and dropped when it unmounts (React's development double-mount included). The Studio is given the
 * neutral base only; every draft reaches it through the adapter. Identity, account switching, session loss and conflicts
 * are the editor's and the adapter's, unchanged: this file adds a way to sign in and a way to sign out, and nothing else.
 */

import { useEffect, useState } from "react";

import { openLocalLab, type LocalLab as LocalLabConnection } from "@/dev/studio-lab/local/lab-client";
import { localPublishPort } from "@/dev/studio-lab/local/publish-client";
import { ConnectedStudio, type AccountProps } from "@/studio/ConnectedStudio";
import type { StudioConnection } from "@/studio/connection";
import { SignInPanel } from "@/dev/studio-lab/local/SignInPanel";
import type { RenderFn } from "@/studio/shell/preview";
import { browserPreview, type PreviewMaker } from "@/lib/draft-media";
import { createStudioDraftAdapter, type StudioDraftAdapter } from "@/lib/studio-draft-adapter";
import type { StudioProfile } from "@/lib/studio-draft-mapping";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import type { Profile } from "@/lib/studio-render/sections";

type Opened = { lab: LocalLabConnection; adapter: StudioDraftAdapter };

export function LocalLab({ url, publishableKey, base, catalog, fonts, storage, fetcher, autosave, preview = browserPreview, render, publishRecheckMs }: {
  url: string;
  publishableKey: string;
  base: Profile;
  catalog: LookCatalogEntry[];
  fonts?: "fallback" | "google";
  /** For tests. */
  storage?: Parameters<typeof openLocalLab>[0]["storage"];
  fetcher?: typeof fetch;
  autosave?: { pauseMs?: number; maxWaitMs?: number; recheckMs?: readonly number[] };
  /** For tests: how a photo's small preview copy is made (the browser's by default). */
  preview?: PreviewMaker;
  /** For tests: how the page is built (the lab's render route by default). */
  render?: RenderFn;
  /** For tests: when a publish whose answer was lost is asked about again. */
  publishRecheckMs?: readonly number[];
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let made: Opened | null = null;
    try {
      const lab = openLocalLab({ url, key: publishableKey, storage, fetcher });
      made = { lab, adapter: createStudioDraftAdapter({ deps: { ...lab.deps, autosave }, base: base as unknown as StudioProfile }) };
      // Made here, in the browser, once per mount, and never during render (a connection made while rendering would be
      // made twice, one of them never disposed).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpened(made);
    } catch {
      setProblem("The local lab could not start.");
    }
    return () => {
      made?.adapter.dispose();
      void made?.lab.dispose();
      setOpened(null);
    };
  }, [url, publishableKey, base, storage, fetcher, autosave]);

  if (problem) return <p role="alert">{problem}</p>;
  if (!opened) return <p role="status">Opening the local lab…</p>;
  return (
    <ConnectedStudio
      connection={opened.lab} adapter={opened.adapter} base={base} catalog={catalog} fonts={fonts} preview={preview} render={render} publishPort={portOf} publishRecheckMs={publishRecheckMs}
      signIn={(label) => <SignInPanel onSignIn={opened.lab.signIn} label={label} />}
      Account={LabAccount}
    />
  );
}

const portOf = (lab: StudioConnection) => localPublishPort(lab.media, lab.ownerId);

/** The lab's account pill, beside the Studio. */
function LabAccount({ state, focusRef }: AccountProps) {
  const { signedIn, signedOut, leaving, signOutProblem, refusal, signOut, live } = state;
  return (
    <aside className="lab-controls lab-account" aria-label="Local lab account (development only)" data-testid="lab-account">
      <span className="lab-toggle" role="status">Local lab · {signOutProblem ? "session not ended" : leaving ? "signing out" : signedIn ? "signed in" : signedOut ? "signed out" : "opening"}</span>
      {signedIn && !leaving ? <button type="button" className="lab-toggle" data-testid="lab-signout" ref={focusRef} onClick={signOut}>Sign out</button> : null}
      {live}
      {refusal ? <span className="lab-toggle" role="alert" data-testid="lab-signout-refused">{refusal}</span> : null}
      {signOutProblem ? <span className="lab-toggle" role="alert" data-testid="lab-signout-problem">{signOutProblem}</span> : null}
    </aside>
  );
}
