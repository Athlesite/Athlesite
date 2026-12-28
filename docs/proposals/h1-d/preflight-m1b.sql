-- READ ONLY. Stage 2: before m1b.sql. M1 has created the draft bucket and given nobody access to it.
-- Stop unless every row is true. CANDIDATE, FOR REVIEW ONLY.
select * from (values
  ('PostgreSQL 17', current_setting('server_version_num')::int / 10000 = 17),
  ('the draft bucket is private, with M1 limits',
   exists (select 1 from storage.buckets where id = 'athlete-media-drafts' and public = false
     and file_size_limit = 5242880 and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'])),
  ('the draft bucket is empty',
   not exists (select 1 from storage.objects where bucket_id = 'athlete-media-drafts')),
  ('no policy names the draft bucket',
   not exists (select 1 from pg_policies where schemaname = 'storage'
     and coalesce(qual, '') || coalesce(with_check, '') like '%athlete-media-drafts%')),
  -- A catch-all policy names no bucket and reaches every one. This is a first look only: the exact
  -- comparison with the reviewed baseline (verify.sql) is what decides.
  ('every permissive policy on storage.objects is limited to a named bucket',
   not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and permissive = 'PERMISSIVE'
     and (coalesce(qual, 'bucket_id = ''') not like '%bucket_id = ''%'
       or coalesce(with_check, 'bucket_id = ''') not like '%bucket_id = ''%'))),
  ('row-level security is on for storage.objects',
   (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass)),
  ('the operation helpers exist',
   to_regprocedure('storage.allow_any_operation(text[])') is not null),
  ('the eligibility function exists',
   to_regprocedure('public.participation_allows_retention()') is not null)
) as checks(name, ok);
