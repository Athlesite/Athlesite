-- M1, slice 1: what a private profile draft may contain.
--
-- NOT A MIGRATION. Nothing reads db/m1/ except the tests, and nothing calls these
-- functions yet. See db/m1/README.md.
--
-- The database half of src/lib/draft-fields.ts. The application checks an athlete's
-- input and sends the checked result; these functions check that result again,
-- because the application runs in the athlete's own browser.
--
-- Two rules hold throughout:
--   * Nothing is repaired. A value is stored exactly as sent or refused.
--   * Every test is written `if (...) is not true then refuse`, so a NULL that
--     reaches a comparison refuses the value instead of letting it through.
--
-- Patterns are matched with COLLATE "C" so the database's locale cannot change what
-- they accept. Lengths are in characters, which assumes a UTF-8 database.
--
-- Each function returns NULL when the value is acceptable. Otherwise it returns the
-- first problem as `field:code`, using the codes of draft-fields.ts.

create schema if not exists private;
revoke all on schema private from public;

-- ── Fixed lists ───────────────────────────────────────────────────────────────

-- The same names as RESERVED_SLUGS in src/lib/athlete-profile.ts.
create function private.draft_reserved_slugs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'get-started', 'edit-profile', 'athletes', 'jordan-bell', 'example', 'api',
    'admin', 'login', 'signup', 'onboarding',
    'guardian',
    'privacy', 'terms',
    'about', 'contact', 'support', 'help', 'pricing', 'blog', 'resources',
    'account', 'settings', 'dashboard',
    'recruiting', 'nil',
    'www', 'app'
  ]::text[]
$$;

-- The same choices as LOOK_OPTIONS and SECTION_KEYS in src/lib/design-settings.ts.
create function private.draft_design_options()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "looks": {
      "cinematic": {
        "palettes": ["night", "cherry", "forest", "gold"],
        "types": ["blockbuster", "velocity", "premiere"],
        "covers": ["left", "center", "split"]
      },
      "editorial": {
        "palettes": ["pitch", "porcelain", "clay", "evening"],
        "types": ["feature", "warm", "classic"],
        "covers": ["split", "cover", "stacked"]
      },
      "highlight": {
        "palettes": ["blaze", "volt", "electric", "crimson", "daylight"],
        "types": ["scoreboard", "stadium", "arena"],
        "covers": ["number", "block", "center"]
      },
      "portrait": {
        "palettes": ["gallery", "bone", "charcoal"],
        "types": ["gallery", "fashion", "heritage"],
        "covers": ["side", "photo", "center"]
      },
      "prospect": {
        "palettes": ["chalk", "field", "maroon", "navy"],
        "types": ["standard", "technical", "grotesk"],
        "covers": ["card", "banner", "compact"]
      }
    },
    "sections": [
      "film", "stats", "results", "story", "custom",
      "milestones", "gallery", "nil", "details"
    ]
  }'::jsonb
$$;

-- ── Highlight URLs ────────────────────────────────────────────────────────────

-- True for an empty slot, an https address, or a YouTube address the profile page
-- embeds (which may be typed with http or no scheme, and is never used as a link).
--
-- The application also runs the address through JavaScript's URL parser, which SQL
-- cannot reproduce. So this accepts a narrower set: everything accepted here is
-- accepted there, and the spellings only the parser understands are refused.
-- README.md lists them.
create function private.draft_highlight_url_ok(p_url text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_parts text[];
  v_scheme text;
  v_authority text;
  v_host text;
  v_port text;
  v_path text;
  v_param text;
  v_key text;
begin
  if p_url is null then
    return false;
  end if;
  if p_url = '' then
    return true;
  end if;

  -- No control characters, no backslash, and nothing JavaScript counts as space.
  if (p_url collate "C" !~
      '[\u0001- \u007f- \\  -     　﻿]'
     ) is not true then
    return false;
  end if;

  -- scheme (optional), authority, and the rest starting at the first / ? or #.
  v_parts := regexp_match(p_url collate "C", '^(?:([A-Za-z]+)://)?([^/?#]*)(.*)$');
  if v_parts is null then
    return false;
  end if;
  v_scheme := lower(coalesce(v_parts[1], '') collate "C");
  v_authority := lower(v_parts[2] collate "C");

  if v_scheme = 'https' then
    -- Plain host names only: no user name, IP address or non-ASCII name.
    if (v_authority ~ '^([a-z0-9_-]+\.)*[a-z][a-z0-9_-]*(:[0-9]{1,5})?$') is not true then
      return false;
    end if;
    v_host := split_part(v_authority, ':', 1);
    v_port := split_part(v_authority, ':', 2);
    -- An encoded international name can itself be malformed, and only the parser knows.
    if (v_host !~ '(^|\.)xn--') is not true then
      return false;
    end if;
    return v_port = '' or v_port::integer <= 65535;
  end if;

  if (v_scheme in ('', 'http')) is not true then
    return false;
  end if;

  v_host := regexp_replace(v_authority, '^www\.', '');
  v_path := split_part(split_part(v_parts[3], '#', 1), '?', 1);

  if v_host = 'youtu.be' then
    return v_path ~ '^/[A-Za-z0-9_-]{11}/?$';
  end if;

  if (v_host in ('youtube.com', 'm.youtube.com', 'music.youtube.com')) is not true then
    return false;
  end if;

  if v_path = '/watch' then
    -- The first `v` decides, as it does for the page. A key that is percent-encoded
    -- might spell `v`, so it is refused rather than decoded.
    foreach v_param in array string_to_array(
      substr(split_part(v_parts[3], '#', 1), length('/watch?') + 1), '&'
    ) loop
      v_key := split_part(v_param, '=', 1);
      if (strpos(v_key, '%') = 0) is not true then
        return false;
      end if;
      if v_key = 'v' then
        return v_param ~ '^v=[A-Za-z0-9_-]{11}$';
      end if;
    end loop;
    return false;
  end if;

  return v_path ~ '^/(embed|shorts)/[A-Za-z0-9_-]{11}/?$';
end;
$$;

create function private.draft_highlight_links_violation(p_value jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_item jsonb;
  v_index bigint;
begin
  if (jsonb_typeof(p_value) = 'array') is not true then
    return ':wrong-type';
  end if;
  if (octet_length(p_value::text) <= 16384) is not true then
    return ':too-large';
  end if;

  for v_item, v_index in
    select e.item, e.position - 1
    from jsonb_array_elements(p_value) with ordinality as e(item, position)
    order by e.position
  loop
    if (jsonb_typeof(v_item) = 'object') is not true then
      return format('[%s]:wrong-type', v_index);
    end if;
    if (
      jsonb_typeof(v_item -> 'label') = 'string'
      and jsonb_typeof(v_item -> 'url') = 'string'
      and (v_item - array['label', 'url']) = '{}'::jsonb
    ) is not true then
      return format('[%s]:wrong-type', v_index);
    end if;
    if private.draft_highlight_url_ok(v_item ->> 'url') is not true then
      return format('[%s].url:insecure-url', v_index);
    end if;
  end loop;

  return null;
end;
$$;

-- ── Design settings ───────────────────────────────────────────────────────────

-- A duplicate-free list of known page sections.
create function private.draft_section_list_violation(p_name text, p_value jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_sections jsonb := private.draft_design_options() -> 'sections';
  v_item jsonb;
  v_index bigint;
  v_seen jsonb := '[]'::jsonb;
begin
  if (jsonb_typeof(p_value) = 'array') is not true then
    return format('.%s:not-an-array', p_name);
  end if;

  for v_item, v_index in
    select e.item, e.position - 1
    from jsonb_array_elements(p_value) with ordinality as e(item, position)
    order by e.position
  loop
    if (jsonb_typeof(v_item) = 'string' and v_sections @> v_item) is not true then
      return format('.%s[%s]:unknown-section', p_name, v_index);
    end if;
    if (not v_seen @> v_item) is not true then
      return format('.%s[%s]:duplicate-section', p_name, v_index);
    end if;
    v_seen := v_seen || v_item;
  end loop;

  return null;
end;
$$;

-- The complete value, every control present. The application turns `{}` and partial
-- changes into this before sending, and upper-cases the accent.
create function private.draft_design_settings_violation(p_value jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_keys constant text[] := array[
    'look', 'palette', 'accent', 'type', 'photo', 'layout', 'order', 'hidden', 'intro'
  ];
  v_layout_keys constant text[] := array['cover', 'stats', 'gallery', 'film', 'mirror'];
  v_layout jsonb;
  v_unknown text;
  v_name text;
  v_look jsonb;
  v_problem text;
begin
  if (jsonb_typeof(p_value) = 'object') is not true then
    return ':not-an-object';
  end if;
  if (octet_length(p_value::text) < 4096) is not true then
    return ':too-large';
  end if;

  select k into v_unknown
  from jsonb_object_keys(p_value - v_keys) as k
  order by k collate "C" limit 1;
  if v_unknown is not null then
    return format('.%s:unknown-key', left(v_unknown, 64));
  end if;
  if (p_value ?& v_keys) is not true then
    return ':incomplete';
  end if;

  v_layout := p_value -> 'layout';
  if (jsonb_typeof(v_layout) = 'object') is not true then
    return '.layout:not-an-object';
  end if;
  select k into v_unknown
  from jsonb_object_keys(v_layout - v_layout_keys) as k
  order by k collate "C" limit 1;
  if v_unknown is not null then
    return format('.layout.%s:unknown-key', left(v_unknown, 64));
  end if;
  if (v_layout ?& v_layout_keys) is not true then
    return ':incomplete';
  end if;

  foreach v_name in array array['look', 'palette', 'accent', 'type', 'photo'] loop
    if (jsonb_typeof(p_value -> v_name) = 'string') is not true then
      return format('.%s:not-a-string', v_name);
    end if;
  end loop;
  foreach v_name in array array['cover', 'stats', 'gallery', 'film'] loop
    if (jsonb_typeof(v_layout -> v_name) = 'string') is not true then
      return format('.layout.%s:not-a-string', v_name);
    end if;
  end loop;
  if (jsonb_typeof(p_value -> 'intro') = 'boolean') is not true then
    return '.intro:not-a-boolean';
  end if;
  if (jsonb_typeof(v_layout -> 'mirror') = 'boolean') is not true then
    return '.layout.mirror:not-a-boolean';
  end if;

  v_look := private.draft_design_options() -> 'looks' -> (p_value ->> 'look');
  if (jsonb_typeof(v_look) = 'object') is not true then
    return '.look:unknown-look';
  end if;

  -- An empty string means "this look's default".
  if (p_value ->> 'palette' = '' or v_look -> 'palettes' @> (p_value -> 'palette')) is not true then
    return '.palette:unknown-palette';
  end if;
  if (p_value ->> 'type' = '' or v_look -> 'types' @> (p_value -> 'type')) is not true then
    return '.type:unknown-type';
  end if;
  if (v_layout ->> 'cover' = '' or v_look -> 'covers' @> (v_layout -> 'cover')) is not true then
    return '.layout.cover:unknown-cover';
  end if;
  -- The only value that reaches CSS.
  if (
    p_value ->> 'accent' = '' or (p_value ->> 'accent') collate "C" ~ '^#[0-9A-F]{6}$'
  ) is not true then
    return '.accent:malformed-accent';
  end if;
  if (p_value ->> 'photo' in ('', 'color', 'mono', 'duotone')) is not true then
    return '.photo:unknown-photo-treatment';
  end if;
  if (v_layout ->> 'stats' in ('', 'spotlight', 'ledger')) is not true then
    return '.layout.stats:unknown-stats-layout';
  end if;
  if (v_layout ->> 'gallery' in ('', 'strip', 'feature', 'folio')) is not true then
    return '.layout.gallery:unknown-gallery-layout';
  end if;
  if (v_layout ->> 'film' in ('', 'list', 'reel')) is not true then
    return '.layout.film:unknown-film-layout';
  end if;

  -- `order: null` means "use the look's own order".
  if (jsonb_typeof(p_value -> 'order') = 'null') is not true then
    v_problem := private.draft_section_list_violation('order', p_value -> 'order');
    if v_problem is not null then
      return v_problem;
    end if;
  end if;
  return private.draft_section_list_violation('hidden', p_value -> 'hidden');
end;
$$;

-- ── One field ─────────────────────────────────────────────────────────────────

create function private.draft_field_violation(p_owner uuid, p_field text, p_value jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_type text := jsonb_typeof(p_value);
  v_text text;
  v_number numeric;
  v_prefix text;
  v_file text;
begin
  if p_owner is null or p_field is null or p_value is null then
    return ':wrong-type';
  end if;

  case p_field
    when 'slug' then
      if (v_type = 'string') is not true then
        return ':wrong-type';
      end if;
      v_text := p_value #>> '{}';
      if (
        v_text collate "C" ~ '^[a-z][a-z0-9-]{2,29}$' and strpos(v_text, '--') = 0
      ) is not true then
        return ':invalid-slug';
      end if;
      if (v_text <> all (private.draft_reserved_slugs())) is not true then
        return ':reserved-slug';
      end if;

    when 'first_name', 'last_name', 'sport', 'position', 'class_year', 'school_or_team',
         'city', 'state', 'recruiting_contact', 'recruiting_notes', 'social_instagram',
         'social_twitter', 'social_tiktok', 'social_hudl', 'social_youtube',
         'social_website', 'nil_contact', 'nil_interests', 'bio' then
      if (v_type = 'string') is not true then
        return ':wrong-type';
      end if;
      if (
        char_length(p_value #>> '{}') <= case when p_field = 'bio' then 5000 else 500 end
      ) is not true then
        return ':too-long';
      end if;

    when 'height_in', 'weight_lb' then
      if v_type = 'null' then
        return null;
      end if;
      if (v_type = 'number') is not true then
        return ':wrong-type';
      end if;
      v_number := (p_value #>> '{}')::numeric;
      -- Range first, so a number with thousands of digits is not worked on.
      if (
        v_number = 0
        or (p_field = 'height_in' and v_number between 12 and 108)
        or (p_field = 'weight_lb' and v_number between 20 and 800)
      ) is not true then
        return ':out-of-range';
      end if;
      if (v_number = trunc(v_number)) is not true then
        return ':wrong-type';
      end if;

    when 'hero_photo_position_x', 'hero_photo_position_y', 'hero_photo_zoom' then
      if (v_type = 'number') is not true then
        return ':wrong-type';
      end if;
      v_number := (p_value #>> '{}')::numeric;
      if (
        case when p_field = 'hero_photo_zoom'
          then v_number between 1 and 1.8
          else v_number between 0 and 1
        end
      ) is not true then
        return ':out-of-range';
      end if;
      -- `numeric` would otherwise keep thousands of decimal places.
      if (scale(v_number) <= 40) is not true then
        return ':out-of-range';
      end if;

    when 'hero_photo_path', 'profile_photo_path' then
      if v_type = 'null' then
        return null;
      end if;
      if (v_type = 'string') is not true then
        return ':wrong-type';
      end if;
      v_text := p_value #>> '{}';
      if (char_length(v_text) <= 500) is not true then
        return ':too-long';
      end if;
      v_prefix := p_owner::text
        || case when p_field = 'hero_photo_path' then '/hero/' else '/profile/' end;
      v_file := substr(v_text, char_length(v_prefix) + 1);
      if (
        left(v_text, char_length(v_prefix)) = v_prefix
        and v_file collate "C" ~ '^[A-Za-z0-9._-]+$'
        and v_file not in ('.', '..')
      ) is not true then
        return ':invalid-path';
      end if;

    when 'highlight_links' then
      return private.draft_highlight_links_violation(p_value);

    when 'recruiting_status' then
      if (
        v_type = 'string' and p_value #>> '{}' in ('open', 'not_open', 'undecided')
      ) is not true then
        return ':invalid-value';
      end if;

    when 'nil_open' then
      if (v_type = 'boolean') is not true then
        return ':wrong-type';
      end if;

    when 'design_settings' then
      return private.draft_design_settings_violation(p_value);

    else
      return ':unknown-field';
  end case;

  return null;
end;
$$;

-- ── The whole draft, or a change to it ────────────────────────────────────────

-- p_owner     the athlete, from the session; never from their input.
-- p_complete  true: every field must be present (create, publish).
--             false: any non-empty selection of fields (autosave).
create function private.draft_fields_violation(p_owner uuid, p_fields jsonb, p_complete boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_allowed constant text[] := array[
    'slug', 'first_name', 'last_name', 'sport', 'position', 'class_year',
    'school_or_team', 'city', 'state', 'height_in', 'weight_lb', 'bio',
    'hero_photo_position_x', 'hero_photo_position_y', 'hero_photo_zoom',
    'hero_photo_path', 'profile_photo_path', 'highlight_links',
    'recruiting_status', 'recruiting_contact', 'recruiting_notes',
    'social_instagram', 'social_twitter', 'social_tiktok', 'social_hudl',
    'social_youtube', 'social_website', 'nil_open', 'nil_contact',
    'nil_interests', 'design_settings'
  ];
  -- Refused like any other unlisted key; named only so the error says why.
  v_forbidden constant text[] := array[
    'id', 'owner_user_id', 'ownerUserId', 'draft_id', 'draftId', 'revision',
    'is_published', 'isPublished', 'design_settings_version', 'hero_source_path',
    'hero_source_sha256', 'created_at', 'updated_at'
  ];
  v_key text;
  v_problem text;
begin
  if p_owner is null or p_complete is null then
    return ':missing-context';
  end if;
  if (jsonb_typeof(p_fields) = 'object') is not true then
    return ':wrong-type';
  end if;
  if (octet_length(p_fields::text) <= 524288) is not true then
    return ':too-large';
  end if;

  select k into v_key
  from jsonb_object_keys(p_fields - v_allowed) as k
  order by k collate "C" limit 1;
  if v_key is not null then
    return left(v_key, 64)
      || case when v_key = any (v_forbidden) then ':forbidden-field' else ':unknown-field' end;
  end if;

  if not p_complete and p_fields = '{}'::jsonb then
    return ':no-fields';
  end if;

  foreach v_key in array v_allowed loop
    if (p_fields ? v_key) is not true then
      if p_complete then
        return v_key || ':missing-field';
      end if;
      continue;
    end if;
    v_problem := private.draft_field_violation(p_owner, v_key, p_fields -> v_key);
    if v_problem is not null then
      return v_key || v_problem;
    end if;
  end loop;

  return null;
end;
$$;

-- ── No caller outside the database ────────────────────────────────────────────

-- PostgreSQL lets everyone execute a new function unless told otherwise. Later
-- slices call these from functions that run as their owner; no client role needs them.
revoke all on function
  private.draft_reserved_slugs(),
  private.draft_design_options(),
  private.draft_highlight_url_ok(text),
  private.draft_highlight_links_violation(jsonb),
  private.draft_section_list_violation(text, jsonb),
  private.draft_design_settings_violation(jsonb),
  private.draft_field_violation(uuid, text, jsonb),
  private.draft_fields_violation(uuid, jsonb, boolean)
from public, anon, authenticated, service_role;
