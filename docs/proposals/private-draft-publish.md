# Proposal: private drafts and explicit Publish Changes

Status: **proposed. Nothing is deployed.** Hosted gates H0 and H1 were run on a disposable project on 2026-12-14 and are
**CONDITIONAL**; renewal of the publisher's credential (H0-15) is **unresolved**, so no production credential is approved. Record:
`docs/proposals/h0-h1-results.md` in PR #42. The detail is in the
[M1 specification](private-draft-m1-spec.md). Aligned with `main` @ `846d062`. Migration histories
were read live by a founder on 2026-12-13.

Founder decisions already made: one private draft covering content **and** design; switching looks
resets incompatible palette, type and cover; invitation-only pilot enforced by the database;
immutable published photos; **during the 18+ pilot, creating and saving a draft require an approved
adult record**. That last one is a pilot limit, not a permanent restriction on minors: the
specification (section 5) lists what guardian support needs later.

## The problem today

`athlete_profiles` is both what the athlete edits and what the public reads, so saving a published
profile changes the public page at once. The public hero also lives in a folder its owner can
write to.

## Shape

- The existing table stays the **published snapshot**; the public RPC and its 18 columns do not
  change.
- A new owner-only table holds the **draft**, written only through a revision-checked function.
- Photos: drafts in a new private bucket; published copies in a second new bucket **no client can
  write**; the old bucket is quarantined.
- A **publisher** process copies the exact bytes the athlete previewed, then one database
  transaction switches the page. Any earlier failure leaves the old page.

## The privileged credential: NOT APPROVED

Something must write the published bucket that athletes cannot. No RLS policy can make a
client-writable object immutable, because signed upload URLs are checked when issued.

**What the publisher needs, and nothing else:**

- in `athlete-media-published` only: select; insert at a pending publication's destination; delete
  of dead copies;
- `EXECUTE` on `commit_publication` and the sweep functions.

It reads draft photos and begins publications with the **athlete's own** token.

| Option | Privilege held | If it leaks or the code is wrong | Unknowns |
| --- | --- | --- | --- |
| **1. Scoped token in an app server route (preferred if H0 passes)** | only the list above, through a custom `publisher` database role | can put wrong bytes into publications athletes have begun and commit them; cannot overwrite or delete a live photo or read private data | whether hosted Storage and the project's signing keys accept such a token |
| 2. Edge Function with the secret key | **everything**: bypasses all RLS, including the publisher limits above | full read and write of all athlete data | none technically; reverses "No service-role key in this project" and needs explicit approval |
| 3. No privileged process | none | published photos stay changeable by their owner | does not meet the requirement |

Facts behind this:

- Supabase documents Storage access with a custom role and a custom-signed token. The page shows
  only a read policy and the shared-secret example; it says nothing about newer signing keys.
- Supabase **injects the secret key into every Edge Function**, and documents no way to turn that
  off. A scoped token inside an Edge Function therefore protects against a leaked token, not
  against faulty function code. That is why option 1 hosts the route with the app.
- Option 1 needs a short-lived token and a rehearsed way to revoke it. How it is renewed without
  keeping the signing secret on the app host is **unsolved** and is part of H0. It also puts a
  secret on the app host, which holds none today.
- Either way, the database can check only that a published copy exists. That its bytes are the
  reviewed ones rests on the publisher.

**Abuse prevention, either option:** verify the caller's token; take no uid, path or bucket from
the request; one pending publication and at most 20 begins per athlete per hour; check size and
leading bytes; upload with `upsert: false`; restrict origins; never log tokens; the sweeper only
deletes what the database marked dead, so triggering it needs no secret.

**Decision requested now:** approve **testing H0** on a non-production project with a scoped
token. Approve no production credential until H0 has answered. If H0 fails, the choice is option 2
or giving up immutable published photos.

## What stays true however it is built

- Unpublish removes the page immediately. It does not cancel photo URLs already issued, which can
  last days; removing the published copy should, and CDN behavior must be measured. Downloads
  cannot be recalled.
- An invitation means a founder admitted an email address. It does not verify age; "18+" remains
  self-attested.
- Anyone can still create an Auth account; without an invite they cannot store or publish.
- Photo metadata stripping is client-side, as today.

## Migrations

Athlete production has 11 migrations and no guardian one. Ops has 2 of its own. Runtime Acceptance has
23: the base 11, the 4 guardian files in this repository, and 8 that exist
only in a founder's local clone, committed but not pushed.

The guardian files stay unchanged and where they are. M1 is released from a **separate folder** holding
exactly the 11 base files and M1, checked against the target's history before anything is applied. The
procedure, the reserved version and the CLI risks are in the specification, section 14. This replaces
the earlier choice between finishing guardian first and moving its files aside. Manual SQL and ledger
repair stay ruled out.

M3, showing design publicly, **widens the public projection** and needs separate approval.

## Sequence

1. First coding milestone: the draft field contract (no database). **Done**, merged in PR #43.
2. Founder: migration histories (**done**); disposable project; gates H0 and H1. Meanwhile the SQL is
   written and tested in `db/m1/`, starting with the field checks in PR #45.
3. Publisher hosting decision.
4. SQL, publisher and app code with contract tests. Merged, not deployed.
5. M1, then M1b, on non-production; H1-D, H1-R, and H2 to H6.
6. Production M1, publisher and app; verify with publishing off. No draft photo access yet.
7. Production M1b, with its own founder approval, only after H1-D, H1-R, H2 and H4 pass. Then switch
   on; invite.

**If draft photo privacy ever fails or cannot be shown**, the rehearsed rollback in the
specification restores a private, deny-all bucket and waits out old links. Athlete access then stays
off until a founder approves turning it back on.

## Founder decisions before SQL

1. Publisher credential, after H0.
2. ~~Who writes SQL.~~ **Decided 2026-12-13:** Claude writes development SQL in `db/m1/` only. Edits under
   `supabase/**` stay denied, so a founder adds the finished migration and its hash pin.
3. ~~Migration ordering.~~ **Decided 2026-12-13:** the separate release folder, with `20261012000002`
   provisionally reserved.
4. The revoked grants, three-bucket Storage policies and invitation design.
5. The photo URL policy.
