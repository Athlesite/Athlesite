import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { buildLabPage } from "@/dev/studio-lab/state";
import { StudioLabView } from "@/dev/studio-lab/view";

export const metadata = { title: "Studio look preview (development)", robots: { index: false, follow: false } };

// Only plain localhost is accepted as the preview's own address.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

export default async function StudioLabPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  assertDevelopment();
  const host = (await headers()).get("host") ?? "";
  if (!LOCAL_HOST.test(host)) notFound();
  return <StudioLabView page={buildLabPage(await searchParams, "http://" + host)} />;
}
