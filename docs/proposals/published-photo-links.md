# Published photos: signed links only

Status: **proposed correction, not deployed.** It covers published photos only. Draft photos (M1b) have their own rules and
are not affected; see the last section.

## The rule

Anyone may make a signed link to one exactly named photo that a published page uses. Nobody may download it directly, read
its details or list. The app already shows photos only through signed links (`signMediaUrl` in
`src/lib/profile-repository.ts`), so it needs no change for this.

## Why not direct downloads

A Storage policy can name the operation it allows. Supabase's hosted service does not send the name it documents:

| Request | [Documented name](https://supabase.com/docs/guides/storage/security/permissions) and [current source](https://github.com/supabase/storage/blob/master/src/http/routes/operations.ts) | Name seen on a hosted Free project, 2026-12-14 |
| --- | --- | --- |
| Download, `/object/authenticated/…` and `/object/…` | `storage.object.get_authenticated` | `object.get_authenticated_info` |
| `HEAD` | `object.head_authenticated_info` | `object.head_authenticated_info` |
| File details | `object.get_authenticated_info` | `object.get_authenticated_info` |
| Sign | `storage.object.sign` | `storage.object.sign` |

Why they differ is not known, and neither is whether other projects behave the same. So a rule that allows downloads either
fails, or also allows reading file details, and could change meaning when Supabase changes. Signing is named the same everywhere.
Storage ignores the `storage.` prefix when it compares names.

## What a signed link does over its life

| Event | What happens | Basis |
| --- | --- | --- |
| **Opening a link** | Only the link's signature, expiry and file are checked. **Our rule is not asked again** | [Source](https://github.com/supabase/storage/blob/master/src/http/routes/object/getSignedObject.ts): the file is looked up with full rights |
| **Expiry** | Storage refuses the link. The app asks for one hour, counted from each page view | Source, and the app |
| **Expiry, if a cache holds a copy** | **The cache may go on serving it.** Expiring a link does not remove its cached copy | [Smart CDN guide](https://supabase.com/docs/guides/storage/cdn/smart-cdn) |
| **Unpublishing** | No new link can be made at once (H1-9). **Links already made keep working** until they expire or the file is deleted | H1-9 for new links; reasoned from the source for old ones, recorded by the next run |
| **Republishing with another photo** | The new photo has a new name. Links to the old one behave as after unpublishing | Publisher design: names are never reused |
| **Replacing a file under the same name** | Not possible for anyone in this design. If it were, an old link would probably show the new file | Source, not confirmed |
| **Deleting the file** | The link stops, and so do cached copies within about a minute. **This is the only way to end one link** | [Downloads guide](https://supabase.com/docs/guides/storage/serving/downloads), [Smart CDN guide](https://supabase.com/docs/guides/storage/cdn/smart-cdn). Not measured by us |
| **Revoking the link-signing key** | Ends every link in the project, drafts and published. Cached copies may remain | [Signing key guide](https://supabase.com/docs/guides/storage/security/signing-keys) |
| **A copy already downloaded** | Cannot be recalled, including one in a visitor's browser cache | |

**So unpublishing is not immediate revocation.** It removes the page and stops new links at once. Links already handed out end when
the sweeper deletes the published copy, plus the cache delay. Until that is measured (gate H2) nobody should be told that a photo
is gone the moment they unpublish.

### What this asks of the publisher and the Studio

- Give a photo to a page as a signed link made for that view. **Never store a signed link**; it expires.
- Every publish writes a new random file name, as the specification already requires. Overwriting would change what old links
  show.
- The sweeper runs right after unpublishing and publishing, not only on its schedule, because deletion is what ends old links.
- Show the athlete "Your page is down. Links to the photo can work for a little longer." rather than promising removal.
- The publisher reads the draft with the athlete's own token and never reads the published bucket, so this change takes nothing
  from it.

## Draft photos are separate

Draft photos stay in another bucket, with **no access at all** until M1b. None of the rules above may be copied there: signing is
exactly what drafts must refuse, even to their owner.

The name difference matters for M1b, though. Its plan lets an owner download their own draft and never sign it. A rule using only the
documented name would refuse every download on the hosted service. The M1b rules must therefore be tested against the name the
service really sends, on production's plan, and must show that allowing it does not also allow signing.

## Still unknown

- How long old links work after deletion, with and without a cached copy, on each plan (gate H2).
- Whether production's project sends the same names.
- Why the hosted name differs, and whether it will change. H1 is run again after any Storage change that affects it.
