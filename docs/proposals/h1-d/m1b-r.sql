-- CANDIDATE M1b-R (draft Storage rollback), FOR REVIEW ONLY. Not a migration. Not approved.
--
-- Step 2 of the rollback in the M1 specification, section 2. Running it does NOT close access by
-- itself: links already issued are not checked against policies again. Steps 3 to 6 must follow.
--
-- M1b adds no grant, role membership or helper, so there is none to revoke.
-- The deny policy is for `public`, which covers anon, authenticated, any publisher role and any
-- later role. Being restrictive, it also overrides a permissive policy that does not name the bucket.

begin;

update storage.buckets
set public = false, file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'athlete-media-drafts';

drop policy if exists "M1b owner uploads a draft photo" on storage.objects;
drop policy if exists "M1b owner replaces a draft photo" on storage.objects;
drop policy if exists "M1b owner reads a draft photo" on storage.objects;
drop policy if exists "M1b owner deletes a draft photo" on storage.objects;
drop policy if exists "M1b eligibility to add a draft photo" on storage.objects;
drop policy if exists "M1b eligibility to replace a draft photo" on storage.objects;

-- Dropped first so that the rollback can be run again, for example after the bucket was opened again.
-- Both statements commit together: there is no moment without the policy.
drop policy if exists "M1b-R draft bucket closed" on storage.objects;

create policy "M1b-R draft bucket closed"
on storage.objects as restrictive for all to public
using (bucket_id <> 'athlete-media-drafts')
with check (bucket_id <> 'athlete-media-drafts');

commit;
