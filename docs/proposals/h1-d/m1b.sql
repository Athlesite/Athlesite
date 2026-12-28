-- CANDIDATE M1b, FOR REVIEW ONLY. Not a migration. Not approved. Never apply to a real project.
--
-- The owner of {uid}/ may upload, replace, download and delete there. Upload and replace also need
-- current eligibility. Nothing is granted to anon or to any publisher role. No signing of any kind.
--
-- Operation names marked UNCONFIRMED have never been seen on hosted Storage. H1-D0 must confirm or
-- correct every one of them first (scripts/hosted-tests/h1-d/operations.json).

begin;

create policy "M1b owner uploads a draft photo"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'athlete-media-drafts'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and storage.allow_any_operation(array[
    'object.upload'
  ])
);

-- Two things need UPDATE: replacing with PUT, and uploading with overwrite on. The app does
-- neither; the specification allows the owner both.
create policy "M1b owner replaces a draft photo"
on storage.objects for update to authenticated
using (
  bucket_id = 'athlete-media-drafts'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and storage.allow_any_operation(array[
    'object.upload',
    'object.upload_update' -- UNCONFIRMED
  ])
)
with check (
  bucket_id = 'athlete-media-drafts'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and storage.allow_any_operation(array[
    'object.upload',
    'object.upload_update' -- UNCONFIRMED
  ])
);

-- A download and reading a file's details share one name on hosted Storage, so the owner also
-- gets the details of their own file. HEAD, listing and signing are not named.
create policy "M1b owner reads a draft photo"
on storage.objects for select to authenticated
using (
  bucket_id = 'athlete-media-drafts'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and storage.allow_any_operation(array[
    'object.get_authenticated_info',
    'object.upload',
    'object.upload_update', -- UNCONFIRMED
    'object.delete', -- UNCONFIRMED
    'object.delete_many'
  ])
);

create policy "M1b owner deletes a draft photo"
on storage.objects for delete to authenticated
using (
  bucket_id = 'athlete-media-drafts'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and storage.allow_any_operation(array[
    'object.delete', -- UNCONFIRMED
    'object.delete_many'
  ])
);

create policy "M1b eligibility to add a draft photo"
on storage.objects as restrictive for insert to authenticated
with check (bucket_id <> 'athlete-media-drafts' or public.participation_allows_retention());

create policy "M1b eligibility to replace a draft photo"
on storage.objects as restrictive for update to authenticated
using (bucket_id <> 'athlete-media-drafts' or public.participation_allows_retention())
with check (bucket_id <> 'athlete-media-drafts' or public.participation_allows_retention());

commit;
