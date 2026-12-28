"use client";

/**
 * The Studio lab connected to the draft adapter, over a MOCK backend. LOCAL DEVELOPMENT ONLY.
 *
 * The adapter and its mock are made when this mounts and dropped when it unmounts (React's development
 * double-mount included), so nothing outlives the page and nothing is made while rendering on the server. The
 * Studio is given the neutral base only; every draft reaches it through the adapter.
 */

import { useEffect, useState } from "react";

import { LabControls } from "@/dev/studio-lab/shell/LabControls";
import { StudioShell } from "@/studio/shell/StudioShell";
import { createLabMock, type LabAccount, type LabMock } from "@/dev/studio-lab/mock-draft-world";
import { createStudioDraftAdapter, type StudioDraftAdapter } from "@/lib/studio-draft-adapter";
import type { StudioProfile } from "@/lib/studio-draft-mapping";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import type { Profile } from "@/lib/studio-render/sections";

export type LabConnection = { mock: LabMock; adapter: StudioDraftAdapter; dispose(): void };

/** Opens the mock backend and the adapter on it. The two example athletes become accounts A and B. */
export function openLabConnection(options: {
  accounts: Record<LabAccount, Profile>;
  /** The neutral profile every draft is laid over, and the Studio falls back to. No athlete's data. */
  base: Profile;
  startAs?: LabAccount | null;
  latencyMs?: number;
  autosave?: { pauseMs?: number; maxWaitMs?: number; recheckMs?: readonly number[] };
}): LabConnection {
  const mock = createLabMock(options.accounts as unknown as Record<LabAccount, StudioProfile>, { startAs: options.startAs, latencyMs: options.latencyMs });
  const adapter = createStudioDraftAdapter({
    deps: { backend: mock.backend, auth: mock.auth, creations: mock.creations, autosave: options.autosave },
    base: options.base as unknown as StudioProfile,
    mock: true,
  });
  return { mock, adapter, dispose: () => adapter.dispose() };
}

export function ConnectedLab({ accounts, base, catalog, fonts }: { accounts: Record<LabAccount, Profile>; base: Profile; catalog: LookCatalogEntry[]; fonts?: "fallback" | "google" }) {
  const [connection, setConnection] = useState<LabConnection | null>(null);
  useEffect(() => {
    const opened = openLabConnection({ accounts, base });
    // Made here, in the browser, once per mount (React's development double-mount disposes and makes it again), and
    // never during render: a connection made while rendering would be made twice and one of them never disposed.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setConnection(opened);
    return () => {
      opened.dispose();
      setConnection(null);
    };
  }, [accounts, base]);
  if (!connection) return <p role="status">Opening the mock backend…</p>;
  return (
    <>
      <StudioShell athletes={[]} athlete="mock" profile={base} catalog={catalog} fonts={fonts} connection={{ adapter: connection.adapter }} />
      <LabControls mock={connection.mock} />
    </>
  );
}
