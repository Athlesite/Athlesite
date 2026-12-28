"use client";

/**
 * The product's Studio: the app's own sign-in, the athlete's own private draft and photos, and publishing closed.
 * Made when this mounts and dropped when it unmounts. Everything shared with the lab is ConnectedStudio.
 */

import { useCallback, useEffect, useState } from "react";

import { AccountMenu } from "@/studio/app/AccountMenu";
import { openAppStudio } from "@/studio/app/client";
import { photoPreparer } from "@/studio/app/photo";
import { closedPublishPort } from "@/studio/app/publish-port";
import { StudioSignIn } from "@/studio/app/StudioSignIn";
import { ConnectedStudio } from "@/studio/ConnectedStudio";
import type { StudioConnection } from "@/studio/connection";
import type { PhotoPreparer } from "@/studio/draft-photos";
import { renderAt, type RenderFn } from "@/studio/shell/preview";
import { browserPreview, type PreviewMaker } from "@/lib/draft-media";
import { createStudioDraftAdapter, type StudioDraftAdapter } from "@/lib/studio-draft-adapter";
import type { StudioProfile } from "@/lib/studio-draft-mapping";
import { STUDIO_RENDER_PATH } from "@/lib/studio-pilot";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import type { Profile } from "@/lib/studio-render/sections";

type Opened = { connection: StudioConnection; adapter: StudioDraftAdapter; render: RenderFn };

const portOf = (connection: StudioConnection) => closedPublishPort(connection.media, connection.ownerId);
const prepareForUpload = photoPreparer();

export type AppStudioProps = {
  base: Profile;
  catalog: LookCatalogEntry[];
  /** Came from "Create your Athlesite": sign-in opens on the steps for someone new. */
  startNew?: boolean;
  /** For tests. */
  open?: () => StudioConnection;
  render?: RenderFn;
  preview?: PreviewMaker;
  prepare?: PhotoPreparer;
  autosave?: { pauseMs?: number; maxWaitMs?: number; recheckMs?: readonly number[] };
};

export function AppStudio({ base, catalog, startNew = false, open = openAppStudio, render, preview = browserPreview, prepare = prepareForUpload, autosave }: AppStudioProps) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let made: Opened | null = null;
    try {
      const connection = open();
      made = {
        connection,
        adapter: createStudioDraftAdapter({ deps: { ...connection.deps, autosave }, base: base as unknown as StudioProfile }),
        render: render ?? renderAt(STUDIO_RENDER_PATH, connection.media.token),
      };
      // Made in the browser, once per mount, and never while rendering (one of two would never be disposed).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOpened(made);
    } catch {
      setProblem(true);
    }
    return () => {
      made?.adapter.dispose();
      void made?.connection.dispose();
      setOpened(null);
    };
  }, [base, open, render, autosave]);

  const signIn = useCallback((label: "Sign in" | "Sign in again", recheck: () => void) => <StudioSignIn startNew={startNew && label === "Sign in"} onSignedIn={recheck} />, [startNew]);

  if (problem) return <p role="alert" className="p-8">Your Studio couldn’t open right now. Reload the page to try again.</p>;
  if (!opened) return <p role="status" className="p-8">Opening your Studio…</p>;
  return (
    <ConnectedStudio
      place="app" connection={opened.connection} adapter={opened.adapter} render={opened.render} base={base} catalog={catalog} fonts="google"
      preview={preview} prepare={prepare} publishPort={portOf} signIn={signIn} Account={AccountMenu}
    />
  );
}
