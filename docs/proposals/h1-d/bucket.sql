-- CANDIDATE, FOR REVIEW ONLY. Not a migration. Not approved. Never apply to a real project.
-- The private draft bucket of the approved M1 specification, section 2. Creating it grants nothing.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'athlete-media-drafts', 'athlete-media-drafts', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp']
);
