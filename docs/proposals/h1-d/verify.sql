-- READ ONLY. Everything that decides who can reach Storage, one row each, to compare exactly with a
-- reviewed baseline: buckets, policies, roles and their attributes, memberships, effective rights, and the
-- definitions of the functions the policies depend on. Used for the open (M1b) and closed (M1b-R) states.
-- On a real project the baseline must come from that project before M1b; the local one will not match it.
-- CANDIDATE, FOR REVIEW ONLY.
with roles as (
  select oid, rolname from pg_roles where left(rolname, 3) <> 'pg_'
),
helpers as (
  select p.oid, p.prosecdef, p.proacl, p.proowner from pg_proc p
  where p.pronamespace in (
          -- auth too: every ownership check rests on auth.uid().
          select oid from pg_namespace where nspname in ('storage', 'private', 'auth'))
     or (p.pronamespace = 'public'::regnamespace and p.proname like 'participation_%')
),
tables as (
  select c.oid, c.oid::regclass::text as name, c.relrowsecurity, c.relforcerowsecurity, c.relowner
  from pg_class c
  where c.relkind in ('r', 'p') and (
    c.relnamespace = 'storage'::regnamespace
    or c.oid in ('public.pilot_invites'::regclass, 'public.athlete_participation'::regclass,
                 'public.account_deletions'::regclass, 'auth.users'::regclass))
)
select kind, name, detail from (
  select 'bucket' as kind, id::text as name,
         concat_ws(' ', 'public=' || public::text, 'limit=' || file_size_limit::text,
                   'types=' || allowed_mime_types::text) as detail
  from storage.buckets
  union all
  select 'policy', tablename || ': ' || policyname,
         concat_ws(' | ', permissive, cmd, roles::text, 'using ' || coalesce(qual, '-'),
                   'check ' || coalesce(with_check, '-'))
  from pg_policies where schemaname in ('storage', 'public', 'auth')
  union all
  select 'row security', name, concat_ws(' ', 'on=' || relrowsecurity::text, 'forced=' || relforcerowsecurity::text,
                                        'owner=' || relowner::regrole::text)
  from tables
  union all
  select 'role', r.rolname::text,
         concat_ws(' ', 'super=' || r.rolsuper::text, 'bypassrls=' || r.rolbypassrls::text,
                   'inherit=' || r.rolinherit::text, 'createrole=' || r.rolcreaterole::text,
                   'login=' || r.rolcanlogin::text)
  from pg_roles r where r.oid in (select oid from roles)
  union all
  select 'membership', m.member::regrole::text || ' in ' || m.roleid::regrole::text,
         concat_ws(' ', 'admin=' || m.admin_option::text, 'inherit=' || m.inherit_option::text,
                   'set=' || m.set_option::text)
  from pg_auth_members m
  where m.member in (select oid from roles) and m.roleid in (select oid from roles)
  union all
  select 'can on table', r.rolname || ' on ' || t.name,
         concat_ws(' ', 'select=' || has_table_privilege(r.oid, t.oid, 'select')::text,
                   'insert=' || has_table_privilege(r.oid, t.oid, 'insert')::text,
                   'update=' || has_table_privilege(r.oid, t.oid, 'update')::text,
                   'delete=' || has_table_privilege(r.oid, t.oid, 'delete')::text,
                   'truncate=' || has_table_privilege(r.oid, t.oid, 'truncate')::text,
                   'references=' || has_table_privilege(r.oid, t.oid, 'references')::text,
                   'trigger=' || has_table_privilege(r.oid, t.oid, 'trigger')::text,
                   -- A grant on a column alone gives no table right above.
                   'column-select=' || has_any_column_privilege(r.oid, t.oid, 'select')::text,
                   'column-insert=' || has_any_column_privilege(r.oid, t.oid, 'insert')::text,
                   'column-update=' || has_any_column_privilege(r.oid, t.oid, 'update')::text,
                   'column-references=' || has_any_column_privilege(r.oid, t.oid, 'references')::text)
  from roles r cross join tables t
  union all
  select 'column grant', t.name || '.' || a.attname, a.attacl::text
  from tables t join pg_attribute a on a.attrelid = t.oid
  where a.attacl is not null and not a.attisdropped
  union all
  select 'role setting', s.setrole::regrole::text, s.setconfig::text
  from pg_db_role_setting s
  union all
  select 'can execute', r.rolname || ' ' || h.oid::regprocedure::text, has_function_privilege(r.oid, h.oid, 'execute')::text
  from roles r cross join helpers h
  union all
  select 'can use schema', r.rolname || ' ' || n.nspname, has_schema_privilege(r.oid, n.oid, 'usage')::text
  from roles r cross join pg_namespace n where n.nspname in ('storage', 'private', 'public', 'auth')
  union all
  select 'function', h.oid::regprocedure::text,
         concat_ws(' ', 'definer=' || h.prosecdef::text, 'owner=' || h.proowner::regrole::text,
                   'acl=' || coalesce(h.proacl::text, 'default'), 'def=' || md5(pg_get_functiondef(h.oid)))
  from helpers h
) as state
order by kind, name, detail;
