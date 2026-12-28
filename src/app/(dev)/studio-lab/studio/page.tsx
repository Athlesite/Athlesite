import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { loadExamples } from "@/dev/studio-lab/examples";
import { isLocalHost } from "@/dev/studio-lab/handlers";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";

export const metadata = { title: "Athlesite Studio (local mock, development)", robots: { index: false, follow: false } };

/**
 * The Studio shell. DEVELOPMENT ONLY: the guard comes first, so a production build answers 404 before
 * anything else runs, and the fictional athletes are loaded only after it (examples.ts).
 *
 * Everything that is the Studio itself (the shell's code, Willy's stylesheet) is imported inside a block
 * that exists only when NODE_ENV is not "production". The bundler replaces NODE_ENV with a constant, so
 * in a production build that block is removed and nothing in it is emitted: not to .next/static, not to
 * .next/server. (A bare `if (production) notFound()` before the import is not enough: the bundler cannot
 * see that notFound() never returns. The check below is the form that works, and a scan of a real build
 * is how it is verified; see docs/proposals/studio-u2-shell.md.)
 */
export default async function StudioPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  assertDevelopment();
  if (process.env.NODE_ENV !== "production") {
    const { StudioShell, ConnectedLab, LocalLab, resolveLabConfig } = await import("@/dev/studio-lab/shell/shell-entry");
    const host = (await headers()).get("host") ?? "";
    if (!isLocalHost(host)) notFound();
    // `?draft=local`: the Studio signed in, with a password, to the lab's LOCAL backend (127.0.0.1, fictional athletes).
    // The address and key come from the lab's own settings file and never from NEXT_PUBLIC_SUPABASE_*; anything missing,
    // ambiguous or not local is refused with a fixed sentence (src/dev/studio-lab/local/config.ts).
    const requested = await searchParams;
    if (requested.draft === "local") {
      const { readLabSettings } = await import("@/dev/studio-lab/local/settings-file");
      const config = resolveLabConfig({ settings: readLabSettings(), env: process.env });
      if (!config.ok) {
        return (
          <main role="alert" style={{ maxWidth: 520, margin: "12vh auto", padding: 20, fontFamily: "system-ui, sans-serif" }}>
            <h1 style={{ fontSize: "1.2rem" }}>The local lab is not available</h1>
            <p>{config.reason}</p>
            <p>Start it from the repository root: <code>node --import ./scripts/register-alias-resolver.mjs scripts/studio-lab/local-backend.mjs</code></p>
          </main>
        );
      }
      return <LocalLab url={config.url} publishableKey={config.key} base={normalizeForEditing({})} catalog={lookCatalog()} fonts={requested.fonts === "google" ? "google" : "fallback"} />;
    }
    const examples = await loadExamples();
    const slugs = Object.keys(examples);
    if (slugs.length === 0) notFound();
    const query = await searchParams;
    const asked = Array.isArray(query.athlete) ? query.athlete[0] : query.athlete;
    const slug = asked && slugs.includes(asked) ? asked : slugs[0];
    const athletes = slugs.map((s) => {
      const data = examples[s].data as Record<string, unknown>;
      return { slug: s, name: [data.firstName, data.lastName].filter((x) => typeof x === "string" && x).join(" ") || s };
    });
    // `?draft=mock`: the Studio connected to the draft adapter over the lab's MOCK backend (two fictional accounts, A and
    // B, holding two of the example athletes). Everything else is the Studio's own stand-in save, as before.
    if (query.draft === "mock" && slugs.length >= 2) {
      return (
        <ConnectedLab
          accounts={{ A: normalizeForEditing(examples[slugs[0]]), B: normalizeForEditing(examples[slugs[1]]) }}
          base={normalizeForEditing({})}
          catalog={lookCatalog()}
          fonts={query.fonts === "google" ? "google" : "fallback"}
        />
      );
    }
    return (
      <StudioShell
        key={slug}
        athletes={athletes}
        athlete={slug}
        profile={normalizeForEditing(examples[slug])}
        catalog={lookCatalog()}
        fonts={query.fonts === "google" ? "google" : "fallback"}
      />
    );
  }
  notFound();
}
