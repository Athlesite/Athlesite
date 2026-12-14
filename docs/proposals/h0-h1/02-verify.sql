-- Read back what 01-setup.sql made. READ ONLY. Keep the output with the results, and
-- run it again before each session: any difference means stop.
select 'role' as kind, rolname::text as name,
  format('login=%s inherit=%s bypassrls=%s super=%s', rolcanlogin, rolinherit, rolbypassrls, rolsuper) as detail
from pg_roles where rolname = 'h0_publisher'
union all
select 'membership', m.roleid::regrole::text, 'held by ' || m.member::regrole::text
from pg_auth_members m
where 'h0_publisher'::regrole in (m.roleid, m.member)
union all
select 'table grant', table_schema || '.' || table_name, grantee || ' ' || string_agg(privilege_type, ',' order by privilege_type)
from information_schema.role_table_grants
where grantee = 'h0_publisher' group by table_schema, table_name, grantee
union all
select 'function', p.oid::regprocedure::text, 'publisher may execute'
from pg_proc p
where p.pronamespace in ('public'::regnamespace, 'h0h1'::regnamespace)
  -- Supabase may add event trigger functions, which nobody can call directly.
  and p.prorettype <> 'event_trigger'::regtype
  and has_function_privilege('h0_publisher', p.oid, 'execute')
union all
select 'policy', polname::text,
  format('%s to %s', polcmd, (select string_agg(coalesce(r::regrole::text, 'public'), ',') from unnest(polroles) as r))
from pg_policy where polrelid in ('storage.objects'::regclass, 'storage.buckets'::regclass)
union all
select 'bucket', id, format('public=%s', public) from storage.buckets
union all
-- Also counts what everybody has been given, which the grants above do not list.
select 'bucket rights', 'h0_publisher', format('select=%s insert=%s update=%s delete=%s',
  has_table_privilege('h0_publisher', 'storage.buckets', 'select'),
  has_table_privilege('h0_publisher', 'storage.buckets', 'insert'),
  has_table_privilege('h0_publisher', 'storage.buckets', 'update'),
  has_table_privilege('h0_publisher', 'storage.buckets', 'delete'))
order by 1, 2, 3;
