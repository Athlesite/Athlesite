# H0 and H1: results of the hosted tests

Status: **hosted testing on the disposable project is finished.** Recorded 2026-12-14.

| Gate | Result | What that rests on |
| --- | --- | --- |
| **H0**, limits of the publisher role | **CONDITIONAL** | All rows of the final run passed. Image resizing, GraphQL and H0-15 are open |
| **H1**, published photo bucket | **CONDITIONAL** | All rows of the final run passed. Image resizing is untested |
| **H0-14**, a revoked signing key is refused | **PASS, within the limits below** | The second of two runs. The first was inconclusive |
| **H0-15**, renewing the publisher's credential | **UNRESOLVED** | Nothing tried. Options in [`h0-15-credential-renewal.md`](h0-15-credential-renewal.md) |

**This is not production authorization**, and none of it shows that the design is secure in every case.

## Three kinds of evidence

| Kind | What it is | What it can show |
| --- | --- | --- |
| **Local** | Tests in an in-memory database and against a stand-in that only imitates Supabase. Run on a developer machine and in CI | That the SQL does what it says in PostgreSQL, and that the runner judges answers correctly. Nothing about Supabase |
| **Disposable hosted project** | A new, empty project on the Free plan, with throwaway roles, buckets and made-up files | How the hosted service answered those requests, that day, on that plan |
| **Production** | **Nothing was run or changed there**, nor in the two other existing projects | Nothing. Production needs its own approval and the gates listed below |

## History, including what failed

Times are 2026-12-14, UTC. Earlier results are kept as recorded and are not replaced by later ones.

| Run | Code | Result |
| --- | --- | --- |
| H0/H1, first, 02:19 | `1e0cb9d` | **FAIL.** Stopped in setup, so no access rule was tested. Two faults in the test requests: an upload without a file type, and emptying a bucket, which needs the secret key |
| H0/H1, one retry, 02:26 | `1e0cb9d` with the two request fixes, not yet committed or reviewed | **FAIL.** H1: 8 of 10 rows passed. H0: 10 of 13. A published photo could not be downloaded directly (H1-4, H1-9, H0-5, H0-12), and deleting a bucket that held files answered "not empty" before checking permission (H0-9). No unauthorized access was seen |
| Diagnostic, 14:53 | A temporary rule that could only restrict, removed afterwards | Hosted Storage names a direct download `object.get_authenticated_info`, not the documented `storage.object.get_authenticated` |
| H0/H1, separately authorized, 20:59 | `754a71d` | All rows passed. **H0 and H1 CONDITIONAL** |
| H0-14, first, 22:25 | `62dada0` | **INCONCLUSIVE.** The Data API said the key was unknown. Storage refused it in words the check did not list |
| H0-14, second, 23:27 | `ac3a716` | **PASS**, within the limits below |

**The criteria changed between runs, and each change was made after seeing a result:**
- The published-photo rule became **signed links only** (a founder decision), so direct download changed from required to forbidden.
- The bucket-delete test moved to an empty bucket, with a permitted user as its control.
- Storage's wording for an unknown key was added to H0-14, together with stricter conditions: the revoked key answered exactly like a
  never-registered one, and other published key IDs answered differently.

In the runs above, the publisher role was confirmed switched off at the end.

## The final H0/H1 run

| Rows | What was observed | Result |
| --- | --- | --- |
| Setup | Empty project, reviewed setup only, every kind of request works where allowed, publisher off at the end | PASS |
| H1-1 to 3 | Clients could not upload, replace, delete, move, copy or make upload links | PASS |
| H1-4 | A signed link to the live photo worked; direct download was refused | PASS |
| H1-5, 6 | Hidden and missing photos were answered alike; nothing was listed | PASS |
| H1-7, 8 | No bulk signing or file details, no public address. **Resizing skipped** | CONDITIONAL |
| H1-9 | No new link after unpublishing. **A link made before still opened** | PASS |
| H1-10 | Storage's table was not reachable through the Data API | PASS |
| H0-1 to 5, 7, 8 | The publisher uploaded only where allowed, overwrote nothing, committed once with a file, deleted only dead copies | PASS |
| H0-6, 9 | It could not read, sign, list or change buckets, including deleting an empty one. **Resizing skipped** | CONDITIONAL |
| H0-10 | Other APIs refused. **GraphQL could not be judged** | CONDITIONAL |
| H0-11, 12, 13 | Expired and forged tokens refused; the emergency stop took effect within 1 second | PASS |

The runner recorded the CONDITIONAL rows as passed. They are marked here because part of each was not exercised.

## What the H0-14 pass means

On the requests sent, Storage and the Data API refused the revoked test key byte for byte as they refused a key never registered. The key was
absent from the public key list, Storage answered the other published EC P-256 key IDs differently, and requests without a token behaved
as before.

It does **not** show that every server, cache or route refuses the key, that revocation is the cause, or that either service holds the
right current keys. How Storage chooses a key is read from its public source. It concerned one test key on a Free project.

## Risks that remain

| Area | Risk |
| --- | --- |
| **Signed link lifetime** | Whoever makes a link chooses how long it lasts, and no practical maximum was found in Storage's source |
| **Revocation** | Unpublishing stops new links only. Links already made keep working until they expire or the file is gone for good; cached copies may outlast both. See [`published-photo-links.md`](published-photo-links.md) |
| **Photo deletion** | How fast old links stop, with caches and re-uploads, is not measured |
| **Draft photos** | **Not tested at all.** The documented download name did not match the hosted one, so their rules must be tested against what the service really sends |
| **Image resizing** | Not available on the Free plan |
| **GraphQL** | Unproven |
| **Publisher credential** | Renewal is unsolved, so no production credential may be created |

## Gates still ahead of production

H0-15; H2 (when links stop working); H3 and H4 (upload time limits); H5 (races and failures); H6 (migration order and rollback); H1-D and
H1-R (draft photo privacy and its rollback). Also: the publisher and new editor are not built, the M1 SQL is not a migration, and every
production step needs founder approval.

## Review

The first versions of the plan and runner had an independent review by a separate Claude agent. The signed-link correction and the H0-14
check were reviewed by Codex, whose final verdicts were "pass with notes". Reviewers read code; they did not run it against Supabase. The
run reports stay on a founder's machine and are not in this repository.
