import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { loadExamples } from "@/dev/studio-lab/examples";
import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { isLocalHost } from "@/dev/studio-lab/handlers";
import { buildLabPage } from "@/dev/studio-lab/state";
import { StudioLabView } from "@/dev/studio-lab/view";

export const metadata = { title: "Studio look preview (development)", robots: { index: false, follow: false } };

export default async function StudioLabPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  assertDevelopment();
  const host = (await headers()).get("host") ?? "";
  if (!isLocalHost(host)) notFound();
  const examples = await loadExamples();
  if (Object.keys(examples).length === 0) notFound();
  return <StudioLabView page={buildLabPage(await searchParams, "http://" + host, examples)} />;
}
