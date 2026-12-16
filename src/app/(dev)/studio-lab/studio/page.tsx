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
    const { StudioShell } = await import("@/dev/studio-lab/shell/shell-entry");
    const host = (await headers()).get("host") ?? "";
    if (!isLocalHost(host)) notFound();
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
