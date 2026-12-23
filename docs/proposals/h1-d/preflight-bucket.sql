-- READ ONLY. Stage 1: before the draft bucket exists (before M1, or before bucket.sql on a disposable project).
-- Stop unless every row is true. CANDIDATE, FOR REVIEW ONLY.
select * from (values
  ('PostgreSQL 17', current_setting('server_version_num')::int / 10000 = 17),
  ('the draft bucket does not exist',
   not exists (select 1 from storage.buckets where id = 'athlete-media-drafts')),
  ('no policy names the draft bucket',
   not exists (select 1 from pg_policies where schemaname = 'storage'
     and coalesce(qual, '') || coalesce(with_check, '') like '%athlete-media-drafts%')),
  -- A catch-all policy names no bucket, and would reach the new one the moment it exists. This is a
  -- first look only: the exact comparison with the reviewed baseline (verify.sql) is what decides.
  ('every permissive policy on storage.objects is limited to a named bucket',
   not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and permissive = 'PERMISSIVE'
     and (coalesce(qual, 'bucket_id = ''') not like '%bucket_id = ''%'
       or coalesce(with_check, 'bucket_id = ''') not like '%bucket_id = ''%'))),
  ('row-level security is on for storage.objects',
   (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass))
) as checks(name, ok);
