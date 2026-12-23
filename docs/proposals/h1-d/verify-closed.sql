-- READ ONLY. After m1b-r.sql: every row must be true. This is necessary, not sufficient: compare
-- verify.sql's rows too, and finish rollback steps 4 to 6. CANDIDATE, FOR REVIEW ONLY.
select * from (values
  ('the draft bucket is private, with M1 limits',
   exists (select 1 from storage.buckets where id = 'athlete-media-drafts' and public = false
     and file_size_limit = 5242880 and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'])),
  ('no M1b policy is left',
   not exists (select 1 from pg_policies where schemaname = 'storage' and policyname like 'M1b owner %'
     or schemaname = 'storage' and policyname like 'M1b eligibility %')),
  ('the restrictive deny policy covers every operation and role',
   exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname = 'M1b-R draft bucket closed' and permissive = 'RESTRICTIVE' and cmd = 'ALL'
     and roles::text = '{public}'
     and qual = '(bucket_id <> ''athlete-media-drafts''::text)' and with_check = qual)),
  ('row-level security is on for storage.objects',
   (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass))
) as checks(name, ok);
