import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { studioPilotOn } from "@/lib/studio-pilot";
import { AppStudio } from "@/studio/app/studio-entry";

/** The switch is read on every request, never at build time. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your Studio — Athlesite",
  description: "Sign in to edit your Athlesite.",
  robots: { index: false, follow: false },
};

/**
 * The athlete's editor. The page itself holds nothing of anyone: only the neutral starting point and the five looks. Who is signed
 * in, and their own draft, are read in the browser as that athlete, under the database's rules.
 */
export default async function StudioPage({ searchParams }: PageProps<"/edit-profile/studio">) {
  if (!studioPilotOn()) redirect("/edit-profile");
  const { start } = await searchParams;
  return <AppStudio base={normalizeForEditing({})} catalog={lookCatalog()} startNew={start === "new"} />;
}
