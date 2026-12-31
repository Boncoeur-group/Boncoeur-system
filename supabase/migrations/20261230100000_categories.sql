-- ==========================================================
-- Categories for documents and photos
--
-- Parents make, rename and delete their own categories. Each document
-- or photo sits in one of them or in none. Deleting a category never
-- deletes what is in it: that is left without a category.
-- ==========================================================

-- ---------- Photos: the categories exist already ----------

alter table public.memories
  alter column category_id drop not null,
  drop constraint memories_category_id_family_id_fkey,
  add constraint memories_category_id_family_id_fkey foreign key (category_id, family_id)
    references public.photo_categories(id, family_id) on delete set null (category_id);

-- ---------- Documents ----------

create table public.document_categories (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (id, family_id)
);
create unique index document_categories_name_idx on public.document_categories (family_id, lower(btrim(name)));

-- The family is part of the key, so a document can't be filed under
-- another family's category.
alter table public.documents
  add column category_id uuid,
  add foreign key (category_id, family_id) references public.document_categories(id, family_id) on delete set null (category_id);
create index documents_category_idx on public.documents (category_id);
comment on column public.documents.category is 'Replaced by category_id. Kept so pages from before this change keep working.';

-- ---------- Starting categories ----------

create function private.add_document_categories() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.document_categories (family_id, name)
  select new.id, unnest(array['Identification', 'Certificates', 'School', 'Medical', 'Property', 'Insurance', 'Money and bank']);
  return null;
end;
$$;
create trigger add_document_categories after insert on public.families
  for each row execute function private.add_document_categories();

insert into public.document_categories (family_id, name)
select f.id, n from public.families f,
  unnest(array['Identification', 'Certificates', 'School', 'Medical', 'Property', 'Insurance', 'Money and bank']) n;

-- Existing documents keep the category they had; "Other" becomes none.
-- Triggers are off so this isn't logged as if a parent had edited them.
alter table public.documents disable trigger user;
update public.documents d set category_id = c.id
from public.document_categories c
where c.family_id = d.family_id and c.name = case d.category
  when 'identification' then 'Identification' when 'certificate' then 'Certificates' when 'school' then 'School'
  when 'medical' then 'Medical' when 'property' then 'Property' when 'insurance' then 'Insurance' end;
alter table public.documents enable trigger user;

-- ---------- Permissions ----------

alter table public.document_categories enable row level security;
-- Kids only learn a category exists if it holds a document they can see.
create policy "read document categories" on public.document_categories
  for select to authenticated using (
    private.is_parent(family_id)
    or (private.is_household(family_id) and exists (select 1 from public.documents d where d.category_id = document_categories.id)));
create policy "parents add" on public.document_categories
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents update" on public.document_categories
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
create policy "parents delete" on public.document_categories
  for delete to authenticated using (private.is_parent(family_id));
grant select, insert (family_id, name), update (name), delete on public.document_categories to authenticated;
grant insert (category_id), update (category_id) on public.documents to authenticated;

create trigger log after insert or delete on public.document_categories
  for each row when (pg_trigger_depth() = 0) execute function private.log_change('Documents', 'category');
create trigger log_update after update on public.document_categories
  for each row execute function private.log_change('Documents', 'category');
