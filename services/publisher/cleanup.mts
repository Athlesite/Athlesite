/**
 * The cleanup worker: published copies that no page needs any more. Specification, section 8, and db/m1/09_photo_cleanup.sql.
 *
 * It decides nothing. The database says which photo may go (`kept` is null), Storage's policy asks the database again at the moment of
 * deleting, and the database looks afterwards whether it is gone. Anything unclear is left alone and looked at in the next run.
 *
 * TWO LOCKS, both closed by default. PUBLISHER_CLEANUP=report (the default) only asks sweep_report, which changes nothing: no photo, no
 * record, no line in the log. And until founders have decided
 * how long photos are kept, the database offers nothing and Storage refuses. It needs neither the browser nor the publishing switch.
 */
import type { Log } from "./log.mts";
import { publishedKind } from "./photo.mts";
import type { Platform } from "./platform.mts";

const LIMIT_MS = 15_000;
const PAGE = 100;
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);

export type CleanupReport = {
  owners: number;
  /** Ended photos that are still there, by what became of them in this run. */
  deleted: number;
  /** May go, and stayed because this run only reports. */
  wouldDelete: number;
  /** Stayed, by the database's reason. */
  kept: Record<string, number>;
  /** Gone, and closed for good. */
  purged: number;
  /** Not finished, or not understood. The next run looks again. */
  unsettled: number;
  complete: boolean;
};

type Item = { id: string; path: string; present: boolean; kept: string | null };

/** The whole list or nothing: an entry that is not understood makes none of them trustworthy. */
export function itemsOf(value: unknown, owner: string): Item[] | null {
  if (!Array.isArray(value)) return null;
  const items: Item[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== "object" || entry === null) return null;
    const { publication_id: id, destination_path: path, present, kept, state } = entry as Record<string, unknown>;
    if (!isUuid(id) || typeof path !== "string" || typeof present !== "boolean" || (state !== "retired" && state !== "abandoned")) return null;
    if (kept !== null && (typeof kept !== "string" || kept === "")) return null; // also when it is missing
    if (kept === null && publishedKind(path, owner) === null) return null;
    items.push({ id, path, present, kept });
  }
  return items;
}

export async function runCleanup({ platform, mode, log, stopped = () => false }: { platform: Platform; mode: "report" | "delete"; log: Log; stopped?: () => boolean }): Promise<CleanupReport> {
  const report: CleanupReport = { owners: 0, deleted: 0, wouldDelete: 0, kept: {}, purged: 0, unsettled: 0, complete: false };

  async function account(owner: string) {
    const answer = await platform.asPublisher(mode === "delete" ? "sweep_list" : "sweep_report", { p_owner: owner }, LIMIT_MS);
    const items = answer.kind === "ok" ? itemsOf(answer.value, owner) : null;
    if (items === null) { report.unsettled += 1; log({ event: "cleanup-account-skipped", reason: answer.kind }); return; }
    for (const { id, path, present, kept } of items) {
      if (stopped()) return;
      // While cleanup is off nothing is closed either.
      if (kept !== null && (present || kept === "cleanup-off")) { report.kept[kept] = (report.kept[kept] ?? 0) + 1; continue; }
      if (mode !== "delete") { if (present) report.wouldDelete += 1; continue; }
      const asked = present ? await platform.deletePublishedPhoto(path, LIMIT_MS) : null;
      // Not allowed, or nobody knows: nothing is written down about it. The next run looks afresh.
      if (asked === "refused" || asked === "lost") { log({ event: "cleanup-photo", publication_id: id, asked, result: "not-looked" }); report.unsettled += 1; continue; }
      // Storage's word is not enough either: the database looks whether it is there.
      const mark = await platform.asPublisher("sweep_mark", { p_publication_id: id }, LIMIT_MS);
      const result = mark.kind === "ok" ? String(mark.value) : mark.kind;
      log({ event: "cleanup-photo", publication_id: id, asked, result });
      const gone = result === "absent" || result === "purged";
      if (present && gone) report.deleted += 1;
      if (result === "purged") report.purged += 1;
      if (!gone) report.unsettled += 1;
    }
  }

  let after: string | null = null;
  for (;;) {
    const answer = await platform.asPublisher("sweep_owners", { p_after: after, p_limit: PAGE }, LIMIT_MS);
    const owners = answer.kind === "ok" ? answer.value : null;
    if (!Array.isArray(owners) || !owners.every(isUuid)) { log({ event: "cleanup-stopped", reason: answer.kind }); break; }
    for (const owner of owners) {
      if (stopped()) break;
      report.owners += 1;
      await account(owner);
    }
    if (stopped()) break;
    if (owners.length < PAGE) { report.complete = true; break; }
    after = owners[owners.length - 1];
  }
  const { kept, ...counts } = report;
  log({ event: "cleanup-finished", mode, ...counts, kept });
  return report;
}
