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
fails, or also allows reading file details, and could change meaning when Supabase changes. Signing has the same name in the
documentation, in the source and in the project we tested.
Storage ignores the `storage.` prefix when it compares names.

## What a signed link does over its life

**Measured** means seen in our own hosted test. **Documented** means Supabase says so and we have not measured it. **Source**
means read in Supabase's code, which the hosted service does not always match.

| Event | What happens | Basis |
| --- | --- | --- |
| **Opening a link** | Its signature, expiry and file are checked. **Our rule is not asked again** | [Source](https://github.com/supabase/storage/blob/master/src/http/routes/object/getSignedObject.ts) |
| **Choosing how long it lasts** | **Whoever makes the link chooses.** The app asks for one hour, but our rule cannot enforce that. While a page is published, any visitor can make a link to its photo that lasts for years | [Source](https://github.com/supabase/storage/blob/master/src/http/routes/object/getSignedURL.ts): no practical maximum. The [reference](https://supabase.com/docs/reference/javascript/storage-from-createsignedurl) names none |
| **Expiry** | Storage refuses the link. A cache may go on serving a copy it holds | Source; [documented](https://supabase.com/docs/guides/storage/cdn/smart-cdn) for Smart CDN |
| **Unpublishing** | No new link can be made. **Links made before keep working** | Measured on 2026-12-14: one link made before unpublishing still opened |
| **Publishing another photo** | It gets a new name. Links to the old photo behave as after unpublishing | Publisher design |
| **Deleting the file, at Storage itself** | All links to that file should fail. **There is no way to end just one** | [Documented](https://supabase.com/docs/guides/storage/serving/downloads), not measured |
| **Deleting the file, in Supabase's Smart CDN** | Copies are said to go within about a minute. Smart CDN is for Pro and above. What other plans do is not stated | Documented, not measured |
| **Deleting the file, in browsers and other caches** | Copies stay for as long as that cache likes. We cannot remove them | Documented |
| **The file comes back after deletion** | A late or repeated upload can put it back under the same name until the upload drain has ended (specification, section 8). **An old link that has not expired then works again**, until the sweeper deletes the file again | Follows from the specification and the source, not measured |
| **Revoking the link-signing key** | Documented to end all signed links. The source treats links without a key id separately, so which older links it covers is unverified. Cached copies may remain | [Documented](https://supabase.com/docs/guides/storage/security/signing-keys), not measured |
| **A copy somebody saved** | Cannot be recalled | |

**So unpublishing is not revocation, and neither is waiting for links to expire.** Unpublishing removes the page and stops new links.
A link also ends at its own expiry, or if the signing key is revoked, but the first can be years away and the second is documented to
end all links in the project, not one (which older links it covers is unverified). The one way to end all links to a single photo, however long they were made to last, is for its file to be gone for good: the
sweeper has deleted it, the upload drain has ended, and a check after that finds it absent (`sweep_mark`, specification section 8). Even then, copies in browsers and other caches may remain. Nobody should be told
that a photo is gone before that point, and never that every copy is.

This is a limit of signed links, not of the sign-only rule: a visitor to a published page can always save the photo.

### What gate H2 must measure

On production's plan, for a link already made and already opened once:

1. after unpublishing, with the file still there;
2. after deletion: at Storage, from a cache, and during a download in progress;
3. **after deletion, then the same name uploaded again, then deletion again;**
4. with a lifetime far longer than the app's, chosen by a visitor;
5. after expiry, with and without a cached copy.

### What this asks of the publisher and the Studio

- Give a photo to a page as a signed link made for that view. **Never store a signed link**; it expires.
- Every publish writes a new random file name, as the specification already requires. Overwriting would change what old links
  show.
- The sweeper runs right after every publish and unpublish, not only on its schedule, because deletion is the only thing that ends
  the links to one old photo whatever their lifetime. If it is down, old links keep working, so its failures need an alert.
- Show the athlete "Your page is down. People who already have a link to the photo may still see it for a while." Do not give a time
  until H2 has measured one.
- The publisher reads the draft with the athlete's own token and never reads the published bucket, so this change takes nothing
  from it.

## Draft photos are separate

Draft photos stay in another bucket, with **no access at all** until M1b. None of the rules above may be copied there: signing is
exactly what drafts must refuse, even to their owner.

The name difference matters for M1b, though. Its plan lets an owner download their own draft and never sign it. A rule using only the
documented name would refuse every download on the hosted service. The M1b rules must therefore be tested against the name the
service really sends, on production's plan, and must show that allowing it does not also allow signing.

## Still unknown

- Everything in the H2 list above. Only the first step, and only once, has been seen.
- Whether production's project sends the same names.
- Why the hosted name differs, and whether it will change. H1 is run again after any Storage change that affects it.
