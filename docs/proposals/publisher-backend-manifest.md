# Publisher backend: what this branch holds, and where it came from

**Unaccepted, local only, not release-ready.** This branch is pull request #54 at `2bd7a09` plus the publishing backend, taken file by
file from the local branch `claude/publish-rehearsal` at `e6d36ae`. That branch stays as it is, with its full history.

"Same" means byte for byte the same file as at `e6d36ae`. "Last changed" is the commit there that changed it last; those commits are not public.

| File | Compared with `e6d36ae` | Last changed |
| --- | --- | --- |
| `.gitignore` | Same | `ef35e17` |
| `db/m1/07_design_settings.sql` | Same | `d81c263` |
| `db/m1/08_publication_status.sql` | Same | `0b1b947` |
| `db/m1/09_photo_cleanup.sql` | Same | `e6d36ae` |
| `db/m1/README.md` | Same | `260dc75` |
| `db/m1/draft-fields.cases.mjs` | Same | `d81c263` |
| `db/m3/01_published_page.sql` | Same | `0b1b947` |
| `db/m3/README.md` | Same | `0b1b947` |
| `docs/proposals/m1-hosted-role-check.sql` | Same | `260dc75` |
| `docs/proposals/m1-publishing-amendments.md` | Same | `0b1b947` |
| `docs/proposals/photo-retention-options.md` | Same | `260dc75` |
| `docs/proposals/private-draft-m1-spec.md` | Same | `d6ae925` |
| `docs/proposals/publishing-recovery-review.md` | Same | `0b1b947` |
| `docs/proposals/publishing-rehearsal.md` | **Changed** | `e6d36ae` |
| `scripts/hosted-tests/h1-d/reviewed-sql.json` | Same | `e6d36ae` |
| `scripts/m1-design-settings-sql.test.mjs` | **Changed** | `d81c263` |
| `scripts/m1-draft-fields-suite.mjs` | Same | `d81c263` |
| `scripts/m1-drafts-suite.mjs` | Same | `9d4bb06` |
| `scripts/m1-hosted-role-check.test.mjs` | Same | `260dc75` |
| `scripts/m1-publication-status-postgres.test.mjs` | Same | `0b1b947` |
| `scripts/m1-publication-status-sql.test.mjs` | Same | `5e0df17` |
| `scripts/m1-publication-status-suite.mjs` | Same | `0b1b947` |
| `scripts/m1-publishing-postgres.test.mjs` | Same | `5e0df17` |
| `scripts/m1-publishing-sql.test.mjs` | Same | `5e0df17` |
| `scripts/m1-publishing-suite.mjs` | Same | `d6ae925` |
| `scripts/m3-files.mjs` | Same | `9d4bb06` |
| `scripts/m3-published-page-postgres.test.mjs` | Same | `075f8d6` |
| `scripts/m3-published-page-sql.test.mjs` | Same | `0b1b947` |
| `scripts/m3-published-page-suite.mjs` | **Changed** | `0b1b947` |
| `scripts/postgres-container.mjs` | Same | `9d4bb06` |
| `scripts/postgres-local.mjs` | Same | `9d4bb06` |
| `scripts/publisher/cleanup-postgres.test.mjs` | Same | `e6d36ae` |
| `scripts/publisher/cleanup-sql.test.mjs` | Same | `260dc75` |
| `scripts/publisher/cleanup-suite.mjs` | Same | `260dc75` |
| `scripts/publisher/local-platform.mjs` | Same | `260dc75` |
| `scripts/publisher/publisher-postgres.test.mjs` | Same | `e6d36ae` |
| `scripts/publisher/publisher.test.mjs` | Same | `260dc75` |
| `scripts/publisher/world.mjs` | Same | `9d4bb06` |
| `scripts/studio-lab/local-backend.mjs` | Same | `260dc75` |
| `scripts/studio-lab/local-backend.photos.test.mjs` | Same | `9f46024` |
| `scripts/studio-lab/local-backend.publishing.test.mjs` | Same | `260dc75` |
| `scripts/studio-lab/local-backend.test.mjs` | Same | `ef35e17` |
| `services/publisher/README.md` | **Changed** | `e6d36ae` |
| `services/publisher/cleanup.mts` | Same | `260dc75` |
| `services/publisher/config.mts` | Same | `260dc75` |
| `services/publisher/direct.mts` | Same | `260dc75` |
| `services/publisher/log.mts` | Same | `9d4bb06` |
| `services/publisher/main.mts` | Same | `260dc75` |
| `services/publisher/photo.mts` | Same | `260dc75` |
| `services/publisher/platform.mts` | Same | `260dc75` |
| `services/publisher/publish.mts` | Same | `260dc75` |
| `services/publisher/self-check.mts` | Same | `e6d36ae` |
| `services/publisher/server.mts` | Same | `260dc75` |
| `src/lib/design-settings-persistence.test.ts` | Same | `d81c263` |
| `src/lib/design-settings.test.ts` | **Changed** | `d81c263` |
| `src/lib/design-settings.ts` | Same | `d81c263` |
| `src/lib/published-page.test.ts` | Same | `075f8d6` |
| `src/lib/published-page.ts` | Same | `075f8d6` |

## What was changed, and why

| File | Change |
| --- | --- |
| `src/lib/design-settings.test.ts` | Compared the design contract with the approved renderer's code. Now compares it with that code's answers, kept as SHA-256 |
| `scripts/m1-design-settings-sql.test.mjs` | "Only `hidden` hides" is compared with the application's design contract instead of the Studio's Preview |
| `scripts/m3-published-page-suite.mjs` | One test drew 60 pages with the renderer. Here the same 60 public designs are compared with a written-out expectation. **That the drawn pages are the same is tested only on `claude/publish-rehearsal`** |
| `services/publisher/README.md`, `docs/proposals/publishing-rehearsal.md` | Say that the Studio is not here |

No SQL, publisher, cleanup, platform or application source file was changed.

## Left out

| What | Why |
| --- | --- |
| Studio lab (`src/dev/studio-lab`, its routes), the ported renderer (`src/lib/studio-render`), their scripts, styles and documents | Frontend |
| Draft client, autosave, editor identity and draft hook (pull requests #49 to #52), Studio adapters, `draft-media.ts`, `m1-draft-client.test.mjs`, and `rejectedPaths` in `draft-fields.ts` | Browser side of saving a draft. The publisher reads the database, never this code |
| `src/proxy.ts`, `AdultAcceptancePanel.tsx`, `eslint.config.mjs` | Changed only for the Studio lab. Here they are as in pull request #54 |
| `scripts/publisher/browser-journey.mjs` | Drives the Studio in Chrome |
| Hosted test runners (`b2-*`, the `h1-d` runner, `h0-h1`), hosted plans, the Runtime Acceptance pause, `docs/ai/NOW.md` | Not needed to build or test the publisher. The `h1-d` list of reviewed SQL is included, because a guard reads it |

`scripts/studio-lab/local-backend.mjs` keeps its path so that it stays the same file. It is the imitation of Auth, Data API and Storage that
the publisher's tests need, and imports nothing of the Studio. Some comments still name the lab, `local-clip.mjs` or the renderer's files.
