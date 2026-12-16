import { SANDBOX } from "@/dev/studio-lab/sandbox";
import { lookName, type LookId } from "@/lib/studio-render/index";

import { DEVICES, LOOK_IDS, hrefFor, type DeviceId, type LabPage } from "@/dev/studio-lab/state";

/**
 * The preview page's content. Plain and synchronous so it can be rendered in a test.
 *
 * The frame is `sandbox="allow-scripts"` and NOTHING else: no allow-same-origin (the page gets an
 * opaque origin and cannot reach this app's cookies, storage or DOM), no allow-popups, no
 * allow-forms, no allow-top-navigation, no allow-modals.
 */
export { SANDBOX };

function Chip({ href, on, children }: { href: string; on: boolean; children: React.ReactNode }) {
  return (
    <a
      href={href}
      aria-current={on ? "true" : undefined}
      className={
        "rounded-full border px-3 py-1 text-sm no-underline " +
        (on ? "border-white bg-white text-black" : "border-white/30 text-white hover:border-white")
      }
    >
      {children}
    </a>
  );
}

export function StudioLabView({ page }: { page: LabPage }) {
  const { state, srcDoc, changes } = page;
  const device = DEVICES[state.device];
  const devices = Object.keys(DEVICES) as DeviceId[];
  return (
    <main className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 text-white" data-testid="studio-lab">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Studio look preview</h1>
        <p className="text-sm text-white/70">
          Local development only. Fictional athletes, no real data, not connected to anything. Not security-approved
          until a Codex review is possible.
        </p>
      </header>

      <section aria-label="Controls" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-20 text-sm text-white/60">Look</span>
          <Chip href={hrefFor(state, { look: "own" })} on={state.look === "own"}>Its own</Chip>
          {LOOK_IDS.map((id: LookId) => (
            <Chip key={id} href={hrefFor(state, { look: id })} on={state.look === id}>{lookName(id)}</Chip>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-20 text-sm text-white/60">Device</span>
          {devices.map((id) => (
            <Chip key={id} href={hrefFor(state, { device: id })} on={state.device === id}>{DEVICES[id].label}</Chip>
          ))}
          <span className="ml-4 w-12 text-sm text-white/60">View</span>
          <Chip href={hrefFor(state, { view: "full" })} on={state.view === "full"}>Full</Chip>
          <Chip href={hrefFor(state, { view: "public" })} on={state.view === "public"}>Public</Chip>
          <span className="ml-4 w-16 text-sm text-white/60">Opening</span>
          <Chip href={hrefFor(state, { opening: false })} on={!state.opening}>Off</Chip>
          <Chip href={hrefFor(state, { opening: true })} on={state.opening}>On</Chip>
          <span className="ml-4 w-12 text-sm text-white/60">Fonts</span>
          <Chip href={hrefFor(state, { fonts: "fallback" })} on={state.fonts === "fallback"}>Fallback</Chip>
          <Chip href={hrefFor(state, { fonts: "google" })} on={state.fonts === "google"}>Approved (web)</Chip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-20 text-sm text-white/60">Athlete</span>
          {page.slugs.map((slug) => (
            <Chip key={slug} href={hrefFor(state, { athlete: slug })} on={state.athlete === slug}>{slug}</Chip>
          ))}
        </div>
      </section>

      <p className="text-xs text-white/60" data-testid="constrain-report">
        {changes.length === 0
          ? "Input checks: nothing was changed."
          : "Input checks changed " + changes.length + " value(s): " + changes.slice(0, 5).map((c) => c.path).join(", ")}
      </p>

      {srcDoc === null ? (
        <p role="alert" className="rounded-lg border border-red-400/60 p-4 text-sm" data-testid="rejected">
          This profile was too large to check, so nothing is shown.
        </p>
      ) : (
      <div className="flex justify-center overflow-auto rounded-lg border border-white/20 bg-neutral-900 p-3">
        <iframe
          title={"Preview of " + state.athlete}
          sandbox={SANDBOX}
          srcDoc={srcDoc}
          referrerPolicy="no-referrer"
          width={device.width}
          height={device.height}
          style={{ width: device.width, maxWidth: "100%", height: device.height, border: 0, background: "#000" }}
          data-device={state.device}
        />
      </div>
      )}
    </main>
  );
}
