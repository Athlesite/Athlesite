-- M3 candidate: the published page and its design, read together.
--
-- NOT A MIGRATION, NOT DEPLOYED, and unaccepted: a review asked for changes, which are not reviewed. Nothing reads db/m3/ except the tests
-- and the local lab. See db/m3/README.md.
--
-- Forward-only, after db/m1/07 and after the first installation has ended. It creates two functions and
-- nothing else: no table, column, policy or trigger, and it changes nothing of M1. The public read of
-- invariant I8, get_published_profile_by_slug, keeps its 18 columns, and is what this one reads.
--
-- WHY ONE ANSWER AND NOT A SECOND READ. The Data API runs every call in a transaction of its own, so a
-- profile read and a design read are two snapshots, and a publish may commit between them. The 18 columns
-- hold no revision, so a reader could not tell. Here one statement reads everything: PostgreSQL gives a
-- statement one snapshot, and the STABLE functions it calls use the same one.
--
-- `version` names the publish the answer comes from, so that a reader can tell two apart: the random id of its
-- record. Not the row's revision: that counts every write, also taking down a page that was never up, and
-- starts again when the row is made again. The id gives nobody a right: only the publisher may use it.
--
-- WHERE THE DESIGN COMES FROM. The live row, as commit_publication wrote it, never a draft. The page is
-- answered only while the record of its last commit names the revision the row has now. After any other
-- write to the row there is no answer at all: nothing shows that its parts belong together.

-- A project where a deletion could open meanwhile, or where another change is under way, refuses this.
-- begin; and commit; around the whole file are added when it becomes a migration.
select private.require_cutover('m3-public-design');

-- What a published page may say about its design, or null when the stored value is not acceptable.
--
-- An allow-list, key by key: a setting added later is private until it is added here. Three things an
-- athlete chose about sections that no visitor can see are not told either:
--   * `hidden` names Details or nothing. A hidden Story or Film is already left out of the profile, and that
--     somebody hid, say, NIL is nobody's business.
--   * `order` keeps the athlete's order of those of the three public sections that a visitor sees. All others
--     follow in one fixed order, also a public one that is hidden or empty: which of the two is not told, nor
--     where it was put. It is still null or complete.
--   * the layouts of Stats and Gallery are empty, and Film's is always the list, which is all a published page
--     draws (src/lib/studio-render/ported/public-view.ts).
--
-- p_profile is the public row that is answered with it. What counts as empty here is empty for the page too
-- (sectionHasContent in src/lib/studio-render/ported/profile.ts).
create function private.public_design(p_design jsonb, p_profile jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when private.draft_design_settings_violation(p_design) is null then
    jsonb_build_object(
      'look', p_design -> 'look',
      'palette', p_design -> 'palette',
      'accent', p_design -> 'accent',
      'type', p_design -> 'type',
      'photo', p_design -> 'photo',
      'layout', jsonb_build_object(
        'cover', p_design -> 'layout' -> 'cover',
        'stats', '',
        'gallery', '',
        'film', 'list',
        'mirror', p_design -> 'layout' -> 'mirror',
        -- Not in a design saved before 07: these are what leaving them out means.
        'shade', coalesce(p_design -> 'layout' -> 'shade', 'true'::jsonb)
      ),
      'order', case when jsonb_typeof(p_design -> 'order') = 'array' then (
        select jsonb_agg(e.section order by
          (s.seen is not true),
          case when s.seen then e.place end,
          e.section collate "C")
        from jsonb_array_elements_text(p_design -> 'order') with ordinality as e(section, place)
        cross join lateral (
          select not private.section_is_hidden(p_design, e.section) and case e.section
            when 'story' then p_profile ->> 'bio' <> ''
            when 'film' then p_profile -> 'highlight_links' <> '[]'::jsonb
            when 'details' then p_profile ->> 'city' <> '' or p_profile ->> 'state' <> ''
              or p_profile ->> 'height_in' is not null or p_profile ->> 'weight_lb' is not null
          end as seen
        ) s
      ) else 'null'::jsonb end,
      'hidden', case when private.section_is_hidden(p_design, 'details')
        then '["details"]'::jsonb else '[]'::jsonb end,
      'intro', p_design -> 'intro',
      'motion', coalesce(p_design -> 'motion', '"full"'::jsonb)
    )
  end
$$;

-- One published page: `contract` (the shape of this answer), `version`, `profile` (exactly the 18 public
-- columns) and `design`. NULL for everything else, always the same: a username nobody has, a page that is
-- not published, one whose record does not match, one whose design cannot be read.
create function public.get_published_page(profile_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'contract', 1,
    'version', m.id,
    'profile', to_jsonb(g),
    'design', private.public_design(p.design_settings, to_jsonb(g))
  )
  from public.get_published_profile_by_slug(profile_slug) g
  join public.athlete_profiles p
    on p.owner_user_id = g.owner_user_id and p.slug = g.slug and p.is_published
  join public.published_media m
    on m.owner_user_id = p.owner_user_id
    and m.state = 'live'
    and m.live_id = p.id
    and m.live_revision_committed = p.revision
    and m.destination_path is not distinct from g.hero_photo_path
  where private.public_design(p.design_settings, to_jsonb(g)) is not null
$$;

revoke all on function private.public_design(jsonb, jsonb), public.get_published_page(text)
from public, anon, authenticated, service_role;
grant execute on function public.get_published_page(text) to anon, authenticated;

comment on function public.get_published_page(text) is
  'One published page by exact username: the 18 public columns and the public part of its design, from one '
  'snapshot, with the version they belong to. Null for anything else. M3 candidate.';

do $$ begin perform private.require_no_unexpected_access(); end; $$;
