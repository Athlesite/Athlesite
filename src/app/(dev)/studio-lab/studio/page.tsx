import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { loadExamples } from "@/dev/studio-lab/examples";
import { isLocalHost } from "@/dev/studio-lab/handlers";
import { StudioShell } from "@/dev/studio-lab/shell/StudioShell";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";

export const metadata = { title: "Athlesite Studio (local mock, development)", robots: { index: false, follow: false } };

/**
 * The Studio shell. DEVELOPMENT ONLY: the guard comes first, so a production build answers 404 before
 * anything else runs, and the fictional athletes are loaded only after it (examples.ts).
 */
export default async function StudioPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  assertDevelopment();
  const host = (await headers()).get("host") ?? "";
  if (!isLocalHost(host)) notFound();
  const examples = await loadExamples();
  const slugs = Object.keys(examples);
  if (slugs.length === 0) notFound();
  const raw = (await searchParams).athlete;
  const asked = Array.isArray(raw) ? raw[0] : raw;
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
      fonts={(await searchParams).fonts === "google" ? "google" : "fallback"}
    />
  );
}
