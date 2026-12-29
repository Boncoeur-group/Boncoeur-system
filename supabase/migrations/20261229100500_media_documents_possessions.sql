-- ============================================================
-- Boncoeur Family — Gallery, documents, possessions, file storage
--
-- Both buckets are private. Files are only reachable through
-- short-lived signed URLs, and Storage checks the policies below
-- before signing.
--
--   family-media      <family_id>/memories/...     gallery photos, videos
--                     <family_id>/members/...      profile pictures
--                     <family_id>/possessions/...  possession photos
--   family-documents  <family_id>/documents/...
-- ============================================================

create table public.photo_categories (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (family_id, name),
  unique (id, family_id)
);

-- One photo or video. Title and caption are both optional.
create table public.memories (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  category_id uuid not null,
  media_type text not null default 'image' check (media_type in ('image', 'video')),
  title text check (char_length(btrim(title)) between 1 and 150),
  caption text check (char_length(btrim(caption)) between 1 and 1000),
  location text check (char_length(location) <= 200),
  -- When the memory happened (typed by a parent) ...
  original_date date,
  -- ... and when it was uploaded (always the server's clock).
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid default auth.uid() references public.profiles(id) on delete set null,
  storage_path text not null unique,
  thumb_path text unique,
  visibility text not null default 'private' check (visibility in ('private', 'visitors')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, family_id),
  -- A record can only point at files inside its own family's folder.
  check (starts_with(storage_path, family_id::text || '/memories/')),
  check (starts_with(thumb_path, family_id::text || '/memories/')),
  foreign key (category_id, family_id) references public.photo_categories(id, family_id)
);
create index memories_family_idx on public.memories (family_id, uploaded_at desc, id);
create index memories_category_idx on public.memories (category_id);

create table public.albums (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 150),
  description text check (char_length(description) <= 1000),
  visibility text not null default 'private' check (visibility in ('private', 'visitors')),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, family_id)
);
create index albums_family_idx on public.albums (family_id);

create table public.album_memories (
  album_id uuid not null,
  memory_id uuid not null,
  family_id uuid not null,
  added_at timestamptz not null default now(),
  primary key (album_id, memory_id),
  foreign key (album_id, family_id) references public.albums(id, family_id) on delete cascade,
  foreign key (memory_id, family_id) references public.memories(id, family_id) on delete cascade
);
create index album_memories_memory_idx on public.album_memories (memory_id);

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  original_name text not null check (char_length(original_name) between 1 and 255),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 200),
  caption text check (char_length(btrim(caption)) between 1 and 1000),
  category text not null default 'other'
    check (category in ('certificate', 'identification', 'school', 'insurance', 'property', 'medical', 'other')),
  storage_path text not null unique,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  -- Private to the parents unless a parent opens it to the kids.
  visibility text not null default 'parents' check (visibility in ('parents', 'kids')),
  uploaded_by uuid default auth.uid() references public.profiles(id) on delete set null,
  uploaded_by_name text not null,
  uploaded_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (starts_with(storage_path, family_id::text || '/documents/'))
);
create index documents_family_idx on public.documents (family_id, uploaded_at desc, id);

create table public.possessions (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 150),
  category text not null default 'other'
    check (category in ('vehicle', 'electronics', 'furniture', 'land', 'house', 'appliance', 'other')),
  -- An estimate of what it is worth now, not the purchase price.
  estimated_value_usd numeric(14, 2) not null check (estimated_value_usd >= 0),
  comment text check (char_length(btrim(comment)) between 1 and 1000),
  acquired_on date,
  visibility text not null default 'parents' check (visibility in ('parents', 'kids')),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, family_id)
);
create index possessions_family_idx on public.possessions (family_id, created_at desc);

create table public.possession_photos (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null,
  possession_id uuid not null,
  storage_path text not null unique,
  created_at timestamptz not null default now(),
  check (starts_with(storage_path, family_id::text || '/possessions/')),
  foreign key (possession_id, family_id) references public.possessions(id, family_id) on delete cascade
);
create index possession_photos_possession_idx on public.possession_photos (possession_id);

-- The uploader's name is filled in by the server.
create function private.stamp_document() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.uploaded_by_name := private.my_name(new.family_id);
  return new;
end;
$$;
create trigger stamp before insert on public.documents for each row execute function private.stamp_document();
create trigger touch before update on public.memories for each row execute function private.touch_updated_at();
create trigger touch before update on public.albums for each row execute function private.touch_updated_at();
create trigger touch before update on public.documents for each row execute function private.touch_updated_at();
create trigger touch before update on public.possessions for each row execute function private.touch_updated_at();

-- ---------- Row Level Security ----------

alter table public.photo_categories enable row level security;
alter table public.memories enable row level security;
alter table public.albums enable row level security;
alter table public.album_memories enable row level security;
alter table public.documents enable row level security;
alter table public.possessions enable row level security;
alter table public.possession_photos enable row level security;

create policy "read media" on public.memories
  for select to authenticated using (
    private.is_household(family_id) or (visibility = 'visitors' and private.is_member(family_id)));
-- Visitors only learn a category exists if it holds something shared.
create policy "read photo categories" on public.photo_categories
  for select to authenticated using (
    private.is_household(family_id)
    or exists (select 1 from public.memories m where m.category_id = photo_categories.id));
create policy "read albums" on public.albums
  for select to authenticated using (
    private.is_household(family_id) or (visibility = 'visitors' and private.is_member(family_id)));
-- A private photo inside a shared album stays private.
create policy "read album photos" on public.album_memories
  for select to authenticated using (
    exists (select 1 from public.albums a where a.id = album_id)
    and exists (select 1 from public.memories m where m.id = memory_id));
create policy "read documents" on public.documents
  for select to authenticated using (
    private.is_parent(family_id) or (visibility = 'kids' and private.is_household(family_id)));
create policy "read possessions" on public.possessions
  for select to authenticated using (
    private.is_parent(family_id) or (visibility = 'kids' and private.is_household(family_id)));
create policy "read possession photos" on public.possession_photos
  for select to authenticated using (exists (select 1 from public.possessions p where p.id = possession_id));

-- Only parents write. The same three policies for every table here.
do $$
declare t text;
begin
  foreach t in array array['photo_categories', 'memories', 'albums', 'album_memories', 'documents', 'possessions', 'possession_photos'] loop
    execute format('create policy "parents add" on public.%I for insert to authenticated with check (private.is_parent(family_id))', t);
    execute format('create policy "parents update" on public.%I for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id))', t);
    execute format('create policy "parents delete" on public.%I for delete to authenticated using (private.is_parent(family_id))', t);
  end loop;
end;
$$;

-- Upload time and uploader are never granted: only the server sets them.
grant select on public.photo_categories, public.memories, public.albums, public.album_memories,
  public.documents, public.possessions, public.possession_photos to authenticated;
grant insert (family_id, name), update (name), delete on public.photo_categories to authenticated;
grant insert (family_id, category_id, media_type, title, caption, location, original_date, storage_path, thumb_path, visibility),
  update (category_id, title, caption, location, original_date, visibility), delete on public.memories to authenticated;
grant insert (family_id, title, description, visibility), update (title, description, visibility), delete on public.albums to authenticated;
grant insert (album_id, memory_id, family_id), delete on public.album_memories to authenticated;
grant insert (family_id, original_name, display_name, caption, category, storage_path, mime_type, size_bytes, visibility),
  update (display_name, caption, category, visibility), delete on public.documents to authenticated;
grant insert (family_id, name, category, estimated_value_usd, comment, acquired_on, visibility),
  update (name, category, estimated_value_usd, comment, acquired_on, visibility), delete on public.possessions to authenticated;
grant insert (family_id, possession_id, storage_path), delete on public.possession_photos to authenticated;

-- ---------- Storage ----------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('family-media', 'family-media', false, 52428800,
   array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime']),
  ('family-documents', 'family-documents', false, 20971520,
   array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain',
         'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);

-- The family a file belongs to, or null if the path is malformed.
create function private.path_family(p_bucket text, p_name text) returns uuid
language sql immutable set search_path = '' as $$
  select case when p_name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    || case p_bucket when 'family-media' then '(memories|members|possessions)' when 'family-documents' then 'documents' else 'none' end
    || '/[A-Za-z0-9._-]+$')
    then split_part(p_name, '/', 1)::uuid end;
$$;

create function private.can_read_file(p_bucket text, p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text := private.my_role(private.path_family(p_bucket, p_name));
  v_folder text := split_part(p_name, '/', 2);
begin
  if v_role is null then return false; end if;
  if v_role = 'parent' then return true; end if;
  if v_folder = 'memories' then
    return v_role = 'kid' or exists (
      select 1 from public.memories
      where (storage_path = p_name or thumb_path = p_name) and visibility = 'visitors');
  end if;
  if v_role <> 'kid' then return false; end if;
  return case v_folder
    when 'members' then true
    when 'documents' then exists (select 1 from public.documents where storage_path = p_name and visibility = 'kids')
    when 'possessions' then exists (
      select 1 from public.possession_photos f join public.possessions p on p.id = f.possession_id
      where f.storage_path = p_name and p.visibility = 'kids')
    else false end;
end;
$$;
grant execute on function private.path_family(text, text), private.can_read_file(text, text) to authenticated;

create policy "family files read" on storage.objects
  for select to authenticated using (
    bucket_id in ('family-media', 'family-documents') and private.can_read_file(bucket_id, name));
create policy "family files upload" on storage.objects
  for insert to authenticated with check (
    bucket_id in ('family-media', 'family-documents') and private.is_parent(private.path_family(bucket_id, name)));
create policy "family files delete" on storage.objects
  for delete to authenticated using (
    bucket_id in ('family-media', 'family-documents') and private.is_parent(private.path_family(bucket_id, name)));
