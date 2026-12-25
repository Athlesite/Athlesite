-- READ ONLY. CANDIDATE, FOR REVIEW ONLY. NOT RUN ON ANY HOSTED PROJECT.
--
-- What the permission audit of db/m1/04 will say about the roles of a hosted project, and about the
-- tables and functions that are already there, before 04 is tried. It needs nothing of M1, creates
-- nothing, and ends in ROLLBACK.
--
-- WHERE: only the disposable Supabase project, in its SQL editor, by a founder, after both founders
-- have allowed it. Never production, Ops or Runtime Acceptance: check the project's name above the
-- editor first, and write its name and the time beside the answer. The answer holds names of roles,
-- tables and functions, and no athlete's data. Do not put the project's reference in this repository.
--
-- WHO: as the role that will apply M1, normally postgres. The first row says who asked.
--
-- STOP unless every row says ok. What to do about each: db/m1/README.md, "Check first on a hosted
-- project". An ok here does not accept anything, and 04 asks for itself when it is applied. 02 and 04
-- first take the known rights of PUBLIC, anon, authenticated and service_role away, on the three tables
-- and the two functions that are there today and that M1 replaces, so those are not counted here.
--
-- STRICTER THAN 04, on purpose:
--   * in the schema private every right counts, also to read. Nothing takes away what is granted there;
--   * a second function with a name M1 uses, but other arguments, is refused (row 15) even if only athletes
--     may run it. 04 goes by the name and accepts that. But nobody has looked at such a function, and it
--     answers to a name the app calls;
--   * row-level security must be on for all three tables (row 14);
--   * the schema private, if it is there, must be the owner's (row 20), not only open to it.
-- NOT SEEN HERE: what somebody grants or creates later, or a reason nobody thought of. The files would
-- still refuse: each is all or nothing.

begin transaction read only;

with
  -- Everything M1 creates by a name of its own, where the name must be free: files 01 to 09. What it replaces in
  -- place is not here. `kind` says what else may not have the name: a table's is shared by every relation and type.
  new_functions (signature) as (
    values
      ('private.address_is_shut_out(text)'),
      ('private.clear_cutover(text)'),
      ('private.confirmed_email(uuid)'),
      ('private.count_profile_revision()'),
      ('private.draft_design_options()'),
      ('private.draft_design_settings_violation(jsonb)'),
      ('private.draft_field_violation(uuid,text,jsonb)'),
      ('private.draft_fields_violation(uuid,jsonb,boolean)'),
      ('private.draft_highlight_links_violation(jsonb)'),
      ('private.draft_highlight_url_ok(text)'),
      ('private.draft_reserved_slugs()'),
      ('private.draft_section_list_violation(text,jsonb)'),
      ('private.end_participation(uuid)'),
      ('private.end_unclaimed_invitation(uuid)'),
      ('private.guard_account_deletion()'),
      ('private.guard_cleanup_log()'),
      ('private.guard_deletion_address()'),
      ('private.guard_ended_invitation()'),
      ('private.guard_invitations_truncate()'),
      ('private.guard_media_end()'),
      ('private.guard_pilot_invite()'),
      ('private.guard_project_state()'),
      ('private.guard_published_username()'),
      ('private.guard_username_reservation()'),
      ('private.guards_off()'),
      ('private.has_visible_character(text)'),
      ('private.last_cleanup(uuid)'),
      ('private.lock_owner(uuid)'),
      ('private.lock_project_state()'),
      ('private.log_cleanup(uuid,text)'),
      ('private.media_keep(uuid)'),
      ('private.media_kept_because(published_media)'),
      ('private.media_kind(uuid)'),
      ('private.media_present(text)'),
      ('private.media_settled_at(published_media)'),
      ('private.open_account_deletion(uuid)'),
      ('private.owner_eligible(uuid)'),
      ('private.publication_lifetime()'),
      ('private.require_cutover(text)'),
      ('private.require_deletions_allowed()'),
      ('private.require_eligible_owner()'),
      ('private.require_free_username(uuid,text)'),
      ('private.require_guards()'),
      ('private.require_no_open_deletion()'),
      ('private.require_no_unexpected_access()'),
      ('private.require_publishable(athlete_profile_drafts,athlete_profiles)'),
      ('private.require_read_committed()'),
      ('private.require_unexpired_publication()'),
      ('private.revoke_pilot_invite(text)'),
      ('private.section_is_hidden(jsonb,text)'),
      ('private.set_media_cleanup(boolean,interval,interval,interval,interval)'),
      ('private.set_publishing(boolean)'),
      ('private.settle_deletion_address(uuid,text)'),
      ('private.shut_out_address(uuid,text)'),
      ('private.shut_out_changed_address()'),
      ('private.start_cutover(text)'),
      ('private.unexpected_callers()'),
      ('private.unexpected_writers()'),
      ('private.write_draft_fields(uuid,jsonb,integer)'),
      ('public.begin_publication(uuid,integer,uuid,integer,text)'),
      ('public.commit_publication(uuid,uuid)'),
      ('public.create_profile_draft(jsonb)'),
      ('public.own_deletion_is_open()'),
      ('public.publication_status(uuid,uuid,integer,uuid,integer,text)'),
      ('public.publisher_access_problems()'),
      ('public.publisher_may_delete(text)'),
      ('public.publisher_may_insert(text)'),
      ('public.save_profile_draft(uuid,integer,jsonb)'),
      ('public.sweep_list(uuid)'),
      ('public.sweep_mark(uuid)'),
      ('public.sweep_owners(uuid,integer)'),
      ('public.sweep_report(uuid)')
  ),
  new_names (kind, on_table, name) as (
    values
      ('relation', 'public', 'pilot_invites'),
      ('relation', 'public', 'account_deletions'),
      ('relation', 'public', 'athlete_profile_drafts'),
      ('relation', 'private', 'published_usernames'),
      ('relation', 'public', 'publishing_switch'),
      ('relation', 'public', 'published_media'),
      ('relation', 'private', 'deletion_addresses'),
      ('relation', 'private', 'project_state'),
      ('relation', 'public', 'published_media_one_pending'),
      ('relation', 'public', 'published_media_one_live'),
      ('relation', 'public', 'published_media_owner_created'),
      ('relation', 'private', 'deletion_addresses_email'),
      ('relation', 'private', 'media_cleanup'),
      ('relation', 'private', 'media_cleanup_log'),
      ('relation', 'private', 'media_cleanup_log_publication'),
      ('column', 'public.athlete_profiles', 'revision'),
      ('column', 'public.athlete_profiles', 'published_at'),
      ('column', 'public.athlete_profiles', 'design_settings'),
      ('column', 'public.athlete_profiles', 'design_settings_version'),
      ('column', 'public.athlete_profiles', 'hero_source_path'),
      ('column', 'public.athlete_profiles', 'hero_source_sha256'),
      ('constraint', 'public.athlete_profiles', 'athlete_profiles_design_pair'),
      ('constraint', 'public.athlete_profiles', 'athlete_profiles_hero_source_pair'),
      ('constraint', 'public.athlete_profiles', 'athlete_profiles_sizes'),
      ('trigger', 'public.athlete_profiles', 'count_profile_revision'),
      ('trigger', 'public.athlete_profiles', 'guard_published_username'),
      ('trigger', 'auth.users', 'shut_out_changed_address'),
      ('trigger', 'auth.users', 'shut_out_new_address')
  ),
  -- What M1 replaces in place. PostgreSQL refuses that if the result or the name of an argument differs, or if an
  -- argument has a default, which none of these has.
  replaced (signature, result, arguments) as (
    values
      ('public.initialize_adult_participation(text,text,text)', 'text', '{p_attestation_version,p_terms_version,p_privacy_version}'),
      ('public.record_acceptance_bundle(text,text,text)', 'text', '{p_attestation_version,p_terms_version,p_privacy_version}'),
      ('public.participation_status()', 'text', '{}'),
      ('public.participation_allows_retention()', 'boolean', '{}'),
      ('public.participation_allows_publication()', 'boolean', '{}')
  ),
  -- Existing things are found in the catalog, never by asking for their name: where this role may not use the
  -- schema, that is an error instead of an answer.
  existing (name, oid) as (
    select n.nspname::text || '.' || c.relname::text, c.oid
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'auth')
      and c.relname in ('athlete_profiles', 'athlete_participation', 'participation_events', 'users')
  ),
  me as (select oid, rolname::text as name from pg_catalog.pg_roles where rolname = current_user),
  roles as (
    select r.oid, r.rolname::text as name, r.rolsuper, r.rolbypassrls,
      pg_catalog.pg_has_role(r.oid, 'authenticated', 'member') as as_athlete,
      pg_catalog.pg_has_role(r.oid, 'pg_write_all_data', 'member') as writes_all,
      pg_catalog.pg_has_role(r.oid, (select oid from me), 'member') as as_owner
    from pg_catalog.pg_roles r
  ),
  memberships as (
    select r.name as member, o.name as belongs_to, o.as_athlete, m.admin_option, m.inherit_option, m.set_option
    from pg_catalog.pg_auth_members m
    join roles r on r.oid = m.member
    join roles o on o.oid = m.roleid
  ),
  -- Every membership of the roles that matter, in words, for the founders to read.
  told as (
    select member, string_agg(
      belongs_to || ' (admin ' || admin_option || ', inherit ' || inherit_option || ', set ' || set_option || ')',
      ', ' order by belongs_to, admin_option) as list
    from memberships group by member
  ),
  -- The three tables of today that 04 guards. Its audit counts these six rights, on a table or a column.
  -- And every table that is in the schema private already.
  tables as (
    select c.oid, c.relowner, c.relacl, c.relrowsecurity,
      case when c.relnamespace = to_regnamespace('private') then 'private' else 'table' end as kind,
      case when c.relnamespace = to_regnamespace('private') then 'private.' else '' end || c.relname::text as name
    from pg_catalog.pg_class c
    where c.relnamespace = to_regnamespace('private') and c.relkind in ('r', 'p')
      or c.oid in (select e.oid from existing e
        where e.name in ('public.athlete_profiles', 'public.athlete_participation', 'public.participation_events'))
  ),
  granted as (
    select t.kind, t.name, t.relowner as owner, g.grantor, g.grantee, g.privilege_type
    from tables t cross join lateral pg_catalog.aclexplode(t.relacl) g
    union
    select t.kind, t.name || '.' || a.attname, t.relowner, g.grantor, g.grantee, g.privilege_type
    from tables t
    join pg_catalog.pg_attribute a on a.attrelid = t.oid and not a.attisdropped
    cross join lateral pg_catalog.aclexplode(a.attacl) g
  ),
  -- The functions whose callers M1 lists, exactly as it makes them. The first two are there today, and it
  -- replaces them in place, which keeps their grants: only on these does it take grants away. The audit goes
  -- by the name, so another function with one of these names counts, whatever its arguments. One with exactly
  -- the arguments of a new one is not a matter of grants: M1 cannot be installed at all, and row 18 says so.
  contract (name, arguments) as (
    values
      ('initialize_adult_participation', '(text,text,text)'),
      ('record_acceptance_bundle', '(text,text,text)'),
      ('create_profile_draft', '(jsonb)'),
      ('save_profile_draft', '(uuid,integer,jsonb)'),
      ('begin_publication', '(uuid,integer,uuid,integer,text)'),
      ('commit_publication', '(uuid,uuid)'),
      ('publication_status', '(uuid,uuid,integer,uuid,integer,text)'),
      ('own_deletion_is_open', '()'),
      ('publisher_may_insert', '(text)'),
      ('publisher_may_delete', '(text)'),
      ('sweep_owners', '(uuid,integer)'),
      ('sweep_list', '(uuid)'),
      ('sweep_report', '(uuid)'),
      ('sweep_mark', '(uuid)'),
      ('publisher_access_problems', '()')
  ),
  -- What is there under a name that M1 needs free. A function by its name and arguments; a table or index also
  -- when it is a view, a sequence or a type of that name.
  taken as (
    select p.oid, 'function ' || f.signature as what
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    join new_functions f on f.signature =
      n.nspname::text || '.' || p.proname::text || '('
        || replace(replace(pg_catalog.oidvectortypes(p.proargtypes), ', ', ','), 'public.', '') || ')'
    union all
    select c.oid, 'relation ' || x.on_table || '.' || x.name
    from new_names x
    join pg_catalog.pg_class c on c.relname = x.name and c.relnamespace = to_regnamespace(x.on_table)
    where x.kind = 'relation'
    union all
    -- A table's own type is not a second object.
    select t.oid, 'type ' || x.on_table || '.' || x.name
    from new_names x
    join pg_catalog.pg_type t on t.typname = x.name and t.typnamespace = to_regnamespace(x.on_table) and t.typrelid = 0
    where x.kind = 'relation'
    union all
    select a.attrelid, 'column ' || x.on_table || '.' || x.name
    from new_names x
    join existing e on e.name = x.on_table
    join pg_catalog.pg_attribute a on a.attrelid = e.oid and a.attname = x.name and not a.attisdropped
    where x.kind = 'column'
    union all
    select c.oid, 'constraint ' || x.name || ' on ' || x.on_table
    from new_names x
    join existing e on e.name = x.on_table
    join pg_catalog.pg_constraint c on c.conrelid = e.oid and c.conname = x.name
    where x.kind = 'constraint'
    union all
    select t.oid, 'trigger ' || x.name || ' on ' || x.on_table
    from new_names x
    join existing e on e.name = x.on_table
    join pg_catalog.pg_trigger t on t.tgrelid = e.oid and t.tgname = x.name
    where x.kind = 'trigger'
  ),
  -- Those, and every function that is in the schema private already.
  functions as (
    select p.oid::regprocedure::text as name, p.proowner as owner, p.proacl,
      case when p.pronamespace = to_regnamespace('private') then 'private' else 'function' end as kind,
      coalesce('(' || replace(pg_catalog.oidvectortypes(p.proargtypes), ', ', ',') || ')' = c.arguments, false) as revoked_by_m1
    from pg_catalog.pg_proc p
    left join contract c on p.pronamespace = 'public'::regnamespace and c.name = p.proname
    where p.pronamespace = to_regnamespace('private')
      or c.name is not null and not exists (select 1 from taken t where t.oid = p.oid)
  ),
  runnable as (
    select f.kind, f.name, f.owner, g.grantor, g.grantee, g.privilege_type, f.revoked_by_m1
    from functions f
    -- No list of grants means PostgreSQL's default, which lets everyone run it.
    cross join lateral pg_catalog.aclexplode(coalesce(f.proacl, pg_catalog.acldefault('f', f.owner))) g
  ),
  -- What the owner's new tables and functions are born with.
  born as (
    select case d.defaclobjtype when 'r' then 'new tables' else 'new functions' end as name,
      d.defaclrole as owner, d.defaclrole as grantor, g.grantee, g.privilege_type
    from pg_catalog.pg_default_acl d cross join lateral pg_catalog.aclexplode(d.defaclacl) g
    where d.defaclrole = (select oid from me) and d.defaclobjtype in ('r', 'f')
      and d.defaclnamespace in (0, 'public'::regnamespace, coalesce(to_regnamespace('private'), 0::oid))
  ),
  -- Of all those, what M1 does not take away: it does so for these four, only what the owner granted,
  -- and never in the schema private.
  left_over as (
    select x.kind, coalesce(r.rolname::text, 'PUBLIC') || ':' || x.privilege_type || ':' || x.name as writer
    from (
      select g.*, g.kind = 'table' as revoked_by_m1 from granted g union all
      select * from runnable union all
      select 'born', b.*, true from born b
    ) x
    left join pg_catalog.pg_roles r on r.oid = x.grantee
    where x.grantee <> x.owner
      and (x.kind = 'private'
        or x.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'EXECUTE'))
      and not (x.revoked_by_m1 and x.grantor = x.owner
        and (x.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role')))
  ),
  checks (place, name, ok, found) as (
    select 1, 'asked by the role that will own M1, which is not a superuser',
      not r.rolsuper and r.name not in ('anon', 'authenticated', 'service_role', 'authenticator'), r.name
    from roles r join me on me.oid = r.oid
    union all
    select 2, 'PostgreSQL 17', current_setting('server_version_num')::int / 10000 = 17, current_setting('server_version')
    union all
    -- Read from the catalog: asking for the name is an error where this role may not use the schema.
    select 3, 'M1 is not installed yet', not exists (
      select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and p.proname = 'unexpected_writers'), null
    union all
    select 4, 'the API login exists and can act as an athlete',
      coalesce(bool_or(r.as_athlete), false), max(t.list)
    from roles r left join told t on t.member = r.name where r.name = 'authenticator'
    union all
    select 5, 'nobody else can act as an athlete, but the owner and the Storage login',
      count(*) = 0, string_agg(r.name || ' <- ' || coalesce(t.list, ''), ' | ' order by r.name)
    from roles r left join told t on t.member = r.name
    where r.as_athlete and not r.rolsuper and r.oid <> (select oid from me)
      and r.name not in ('authenticated', 'authenticator', 'supabase_storage_admin')
    union all
    select 6, 'the Storage login can only through authenticator, and cannot hand that on',
      count(*) filter (where m.as_athlete and (m.belongs_to <> 'authenticator' or m.admin_option)) = 0,
      string_agg(m.belongs_to || ' (admin ' || m.admin_option || ', inherit ' || m.inherit_option || ', set ' || m.set_option || ')',
        ', ' order by m.belongs_to, m.admin_option)
    from memberships m where m.member = 'supabase_storage_admin'
    union all
    select 7, 'nobody but a superuser can become the owner',
      count(*) = 0, string_agg(r.name || ' <- ' || coalesce(t.list, ''), ' | ' order by r.name)
    from roles r left join told t on t.member = r.name
    where r.as_owner and r.oid <> (select oid from me)
      and (not r.rolsuper or r.name in ('anon', 'authenticated', 'service_role', 'authenticator'))
    union all
    select 8, 'the Supabase CLI has left no login of its own (cli_login_...)',
      count(*) = 0, string_agg(r.name || ' <- ' || coalesce(t.list, ''), ' | ' order by r.name)
    from roles r left join told t on t.member = r.name where r.name ~ '^cli_login_'
    union all
    select 9, 'nobody but the owner may write everything',
      count(*) = 0, string_agg(r.name, ', ' order by r.name)
    from roles r where r.writes_all and not r.rolsuper and r.name <> 'pg_write_all_data' and r.oid <> (select oid from me)
    union all
    select 10, 'row-level security holds for athletes, visitors and both logins',
      count(*) = 0, string_agg(r.name, ', ' order by r.name)
    from roles r where r.rolbypassrls and r.name in ('anon', 'authenticated', 'authenticator', 'supabase_storage_admin')
    union all
    select 11, 'athletes and visitors belong to no other role',
      count(*) = 0, string_agg(m.member || ' <- ' || m.belongs_to, ', ' order by m.member, m.belongs_to)
    from memberships m where m.member in ('anon', 'authenticated')
    union all
    select 12, 'the owner may use the schema auth, and add a trigger to auth.users',
      has_schema_privilege('auth', 'usage') and has_table_privilege((select e.oid from existing e where e.name = 'auth.users'), 'trigger'),
      case when not has_schema_privilege('auth', 'usage') then 'may not use the schema auth' end
    union all
    select 13, 'the three tables belong to the owner, and nobody unexpected may write them',
      (select count(*) = 3 and bool_and(t.relowner = (select oid from me)) from tables t where t.kind = 'table')
        and (select count(*) = 0 from left_over l where l.kind = 'table'),
      concat_ws(' | ',
        (select string_agg(t.name || ' belongs to ' || pg_catalog.pg_get_userbyid(t.relowner), ', ' order by t.name)
          from tables t where t.kind = 'table' and t.relowner <> (select oid from me)),
        (select string_agg(l.writer, ', ' order by l.writer) from left_over l where l.kind = 'table'))
    union all
    select 14, 'row-level security is on for the three tables',
      count(*) = 0, string_agg(t.name, ', ' order by t.name)
    from tables t where t.kind = 'table' and not t.relrowsecurity
    union all
    select 15, 'functions with a name M1 uses are the owner''s, and nobody unexpected may run one',
      count(*) = 0, string_agg(u.what, ', ' order by u.what)
    from (
      select l.writer as what from left_over l where l.kind = 'function'
      union all
      select f.name || ' belongs to ' || pg_catalog.pg_get_userbyid(f.owner)
      from functions f where f.kind = 'function' and f.owner <> (select oid from me)
    ) u
    union all
    select 16, 'what the owner creates is not granted to anybody unexpected',
      count(*) = 0, string_agg(l.writer, ', ' order by l.writer)
    from left_over l where l.kind = 'born'
    union all
    select 17, 'what is in the schema private is the owner''s, and nobody else has a right to it',
      count(*) = 0, string_agg(u.what, ', ' order by u.what)
    from (
      select l.writer as what from left_over l where l.kind = 'private'
      union all
      select t.name || ' belongs to ' || pg_catalog.pg_get_userbyid(t.relowner)
      from tables t where t.kind = 'private' and t.relowner <> (select oid from me)
      union all
      select f.name || ' belongs to ' || pg_catalog.pg_get_userbyid(f.owner)
      from functions f where f.kind = 'private' and f.owner <> (select oid from me)
    ) u
    union all
    select 18, 'nothing is there under a name that M1 needs free',
      count(*) = 0, string_agg(t.what, ', ' order by t.what)
    from taken t
    union all
    select 19, 'the five functions M1 replaces are the owner''s, with the result and arguments it expects',
      count(*) = 0, string_agg(r.signature, ', ' order by r.signature)
    from replaced r
    left join pg_catalog.pg_proc p on p.pronamespace = 'public'::regnamespace
      and 'public.' || p.proname::text || '(' || replace(pg_catalog.oidvectortypes(p.proargtypes), ', ', ',') || ')' = r.signature
    where (p.prokind = 'f' and not p.proretset and p.pronargdefaults = 0 and p.prorettype = r.result::regtype
      and coalesce(p.proargnames, '{}') = r.arguments::text[] and p.proowner = (select oid from me)) is not true
    union all
    -- `create schema if not exists` asks for the right to add a schema also when it is there already. And an owner can
    -- have taken its own rights away.
    select 20, 'the owner may add a schema, and use and create in public and, if it is there, in its own schema private',
      count(*) = 0, string_agg(u.what, ', ' order by u.what)
    from (
      select 'may not add a schema to the database' as what where not has_database_privilege(current_database(), 'create')
      union all
      select 'may not ' || r.need || ' in ' || n.nspname
      from pg_catalog.pg_namespace n cross join (values ('use'), ('create')) as r (need)
      where n.nspname in ('public', 'private')
        and not has_schema_privilege(n.oid, case r.need when 'use' then 'usage' else r.need end)
      union all
      select 'private belongs to ' || pg_catalog.pg_get_userbyid(n.nspowner)
      from pg_catalog.pg_namespace n where n.nspname = 'private' and n.nspowner <> (select oid from me)
    ) u
    union all
    -- 09 decides from this table whether a published photo is gone. Where row-level security applied to the owner, a
    -- photo that is there would look deleted. 09 stops then.
    select 21, 'the owner sees every row of storage.objects, whatever its policies say',
      count(*) = 1 and bool_and(u.what is null), case when count(*) = 0 then 'there is no such table' else string_agg(u.what, ', ') end
    from (
      select nullif(concat_ws(', ',
        case when not has_schema_privilege(n.oid, 'usage') then 'may not use the schema storage' end,
        case when not has_table_privilege(c.oid, 'select') then 'may not read it' end,
        case when row_security_active(c.oid) then 'row-level security applies to the owner' end), '') as what
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'storage' and c.relname = 'objects'
    ) u
  )
select name as "check", ok, found from checks order by place;

rollback;
