-- ============================================================
-- Boncoeur Family — Families, members, roles, invitations
--
-- Security model used by every migration in this folder:
--   * Nothing is reachable by default. Privileges are revoked first,
--     then each table/column/function is granted on purpose.
--   * RLS decides which ROWS a user may touch; column-level grants
--     decide which COLUMNS a client may ever write. Columns such as
--     created_by and created_at are simply never granted, so they can
--     only come from their server-side defaults.
--   * A person's role lives in family_members, never in their own
--     editable profile.
--   * Helper functions live in the "private" schema, which the API
--     does not expose, and always pin search_path.
-- ============================================================

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

-- ---------- Tables ----------

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 1 and 120),
  email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.families (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  currency text not null default 'RWF' check (currency ~ '^[A-Z]{3}$'),
  timezone text not null default 'Africa/Kigali',
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A member may exist without a login (user_id is null), so young
-- children can still be given tasks.
create table public.family_members (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  role text not null check (role in ('parent', 'kid', 'visitor')),
  full_name text not null check (char_length(btrim(full_name)) between 1 and 120),
  relationship text not null default 'other'
    check (relationship in ('mother', 'father', 'son', 'daughter', 'relative', 'friend', 'other')),
  date_of_birth date check (date_of_birth > date '1900-01-01'),
  photo_path text,
  username text unique check (username ~ '^[a-z0-9][a-z0-9._]{2,29}$'),
  is_active boolean not null default true,
  -- Registered but not yet let in by a parent. Sees nothing until then.
  is_pending boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not (is_active and is_pending)),
  unique (family_id, user_id),
  -- Lets other tables use (member, family) foreign keys, which makes
  -- it impossible to link records across two families.
  unique (id, family_id)
);
create index family_members_user_idx on public.family_members (user_id);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role text not null check (role in ('parent', 'kid', 'visitor')),
  full_name text not null check (char_length(btrim(full_name)) between 1 and 120),
  relationship text not null default 'other'
    check (relationship in ('mother', 'father', 'son', 'daughter', 'relative', 'friend', 'other')),
  member_id uuid,
  token_hash text not null unique,
  invited_by uuid default auth.uid() references public.profiles(id) on delete set null,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (member_id, family_id) references public.family_members(id, family_id) on delete cascade
);
create index invitations_family_idx on public.invitations (family_id, created_at desc);
create index invitations_member_idx on public.invitations (member_id);

-- ---------- Role helpers ----------
-- SECURITY DEFINER so policies can look up a role without recursing
-- into the policies of family_members itself.

create function private.my_role(p_family uuid) returns text
language sql stable security definer set search_path = '' as $$
  select role from public.family_members
  where family_id = p_family and user_id = auth.uid() and is_active;
$$;

create function private.my_member_id(p_family uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.family_members
  where family_id = p_family and user_id = auth.uid() and is_active;
$$;

create function private.is_parent(p_family uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(private.my_role(p_family) = 'parent', false);
$$;

-- Parents and kids, i.e. everyone except visitors.
create function private.is_household(p_family uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(private.my_role(p_family) in ('parent', 'kid'), false);
$$;

create function private.is_member(p_family uuid) returns boolean
language sql stable set search_path = '' as $$
  select private.my_role(p_family) is not null;
$$;

create function private.family_today(p_family uuid) returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone timezone)::date from public.families where id = p_family;
$$;

create function private.require_parent(p_family uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not private.is_parent(p_family) then
    raise exception 'Only a parent can do this.' using errcode = '42501';
  end if;
end;
$$;

grant execute on function
  private.my_role(uuid), private.my_member_id(uuid), private.is_parent(uuid),
  private.is_household(uuid), private.is_member(uuid), private.family_today(uuid),
  private.require_parent(uuid)
to authenticated;

-- ---------- Shared triggers ----------

create function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger touch before update on public.profiles for each row execute function private.touch_updated_at();
create trigger touch before update on public.families for each row execute function private.touch_updated_at();
create trigger touch before update on public.family_members for each row execute function private.touch_updated_at();

-- ---------- Profiles follow auth.users ----------
-- Only the name is taken from sign-up data. Anything else a client
-- puts there (such as a role) is ignored.

create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name, email)
  values (new.id,
          left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1), 'Member'), 120),
          new.email);
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

create function private.handle_user_email_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end;
$$;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function private.handle_user_email_change();

-- ---------- New users are visitors ----------
-- Once somebody confirms their email they are added to the family as a
-- VISITOR. The role is fixed here: nothing sent by the browser is read.
-- They stay "pending" (and see nothing) until a parent lets them in,
-- because anyone on the internet can fill in a sign-up form.

create function private.register_visitor(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.family_members (family_id, user_id, role, full_name, relationship, is_active, is_pending)
  select f.id, p.id, 'visitor', p.full_name, 'other', false, true
  from public.families f cross join public.profiles p
  where p.id = p_user and p.email not like '%@child.boncoeur.invalid'
    and (select count(*) from public.families) = 1
    and not exists (select 1 from public.family_members m where m.user_id = p.id)
  on conflict (family_id, user_id) do nothing;
$$;

create function private.on_user_confirmed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.register_visitor(new.id);
  return new;
end;
$$;
create trigger on_auth_user_confirmed after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function private.on_user_confirmed();

-- For people who signed up before the family existed. Takes no input,
-- so it can only ever produce a pending visitor.
create function public.request_access() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users where id = auth.uid() and email_confirmed_at is not null) then
    perform private.register_visitor(auth.uid());
  end if;
end;
$$;
grant execute on function public.request_access() to authenticated;

-- ---------- Integrity guards ----------

create function private.clear_pending() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.is_active then new.is_pending := false; end if;
  return new;
end;
$$;
create trigger clear_pending before update on public.family_members
  for each row execute function private.clear_pending();


create function private.check_timezone() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown timezone: %', new.timezone using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger check_timezone before insert or update of timezone on public.families
  for each row execute function private.check_timezone();

-- A family must always keep one active parent who can log in.
create function private.keep_one_parent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'parent' and old.is_active and old.user_id is not null then
    -- Locking the family stops two parents removing each other at once.
    -- No row means the whole family is being deleted, which is fine.
    perform 1 from public.families where id = old.family_id for update;
    if found and not exists (
      select 1 from public.family_members
      where family_id = old.family_id and role = 'parent' and is_active and user_id is not null
    ) then
      raise exception 'The family must keep at least one active parent with a login.' using errcode = '23514';
    end if;
  end if;
  return null;
end;
$$;
create trigger keep_one_parent after update or delete on public.family_members
  for each row execute function private.keep_one_parent();

-- ---------- Row Level Security ----------

alter table public.profiles enable row level security;
alter table public.families enable row level security;
alter table public.family_members enable row level security;
alter table public.invitations enable row level security;

create policy "own profile read" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "own profile update" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "members read family" on public.families
  for select to authenticated using (private.is_member(id));
create policy "parents update family" on public.families
  for update to authenticated using (private.is_parent(id)) with check (private.is_parent(id));

-- Kids see the household but not the visitor list. Visitors see only themselves.
create policy "read members" on public.family_members
  for select to authenticated using (
    private.is_parent(family_id)
    or (user_id = (select auth.uid()) and is_active)
    or (role in ('parent', 'kid') and is_active and private.is_household(family_id))
  );
create policy "parents add members" on public.family_members
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents update members" on public.family_members
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
create policy "parents delete members" on public.family_members
  for delete to authenticated using (private.is_parent(family_id));

create policy "parents read invitations" on public.invitations
  for select to authenticated using (private.is_parent(family_id));

grant select on public.profiles, public.families, public.family_members to authenticated;
grant update (full_name) on public.profiles to authenticated;
-- currency is left out: changing it would silently relabel old amounts.
grant update (name, timezone) on public.families to authenticated;
-- user_id and username are left out: a login is only ever attached by
-- accept_invitation() or the child-login Edge Function.
grant insert (family_id, role, full_name, relationship, date_of_birth, photo_path) on public.family_members to authenticated;
-- is_pending is only used to decline a request (it cannot be true for an active member).
grant update (role, full_name, relationship, date_of_birth, photo_path, is_active, is_pending) on public.family_members to authenticated;
grant delete on public.family_members to authenticated;
-- token_hash is left out on purpose.
grant select (id, family_id, email, role, full_name, relationship, member_id, invited_by, expires_at, accepted_at, revoked_at, created_at)
  on public.invitations to authenticated;

-- ---------- Invitations ----------

create function private.hash_token(p_token text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;

-- Returns the secret token once. Only its hash is stored.
create function public.create_invitation(
  p_family_id uuid, p_email text, p_role text, p_full_name text,
  p_relationship text default 'other', p_member_id uuid default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_email text := lower(btrim(p_email));
begin
  perform private.require_parent(p_family_id);

  if p_member_id is not null and not exists (
    select 1 from public.family_members
    where id = p_member_id and family_id = p_family_id and user_id is null and is_active and role = p_role
  ) then
    raise exception 'This member already has a login or cannot be invited.' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.family_members m join public.profiles p on p.id = m.user_id
    where m.family_id = p_family_id and lower(p.email) = v_email and not m.is_pending
  ) then
    raise exception 'Someone with this email is already in the family.' using errcode = '23505';
  end if;

  -- A new invitation replaces any earlier one for the same person.
  update public.invitations set revoked_at = now()
  where family_id = p_family_id and accepted_at is null and revoked_at is null
    and (email = v_email or member_id = p_member_id);

  insert into public.invitations (family_id, email, role, full_name, relationship, member_id, token_hash)
  values (p_family_id, v_email, p_role, btrim(p_full_name), p_relationship, p_member_id, private.hash_token(v_token));
  return v_token;
end;
$$;

create function public.revoke_invitation(p_invitation_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  select family_id into v_family from public.invitations where id = p_invitation_id;
  perform private.require_parent(v_family);
  update public.invitations set revoked_at = now()
  where id = p_invitation_id and accepted_at is null and revoked_at is null;
end;
$$;

-- Lets the invite page show who the invitation is for. Needs the token.
create function public.get_invitation(p_token text)
returns table (family_name text, role text, full_name text, email text)
language sql stable security definer set search_path = '' as $$
  select f.name, i.role, i.full_name, i.email
  from public.invitations i join public.families f on f.id = i.family_id
  where i.token_hash = private.hash_token(p_token)
    and i.accepted_at is null and i.revoked_at is null and i.expires_at > now();
$$;

create function public.accept_invitation(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.invitations;
  v_email text;
begin
  select lower(email) into v_email from auth.users
  where id = auth.uid() and email_confirmed_at is not null;
  if v_email is null then
    raise exception 'Please log in with a confirmed email address first.' using errcode = '42501';
  end if;

  select * into v_inv from public.invitations
  where token_hash = private.hash_token(p_token) for update;
  if not found or v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now() then
    raise exception 'This invitation is no longer valid. Ask a parent for a new one.' using errcode = '22023';
  end if;
  if v_inv.email <> v_email then
    raise exception 'This invitation was sent to a different email address.' using errcode = '42501';
  end if;
  -- Someone who registered first is waiting as a visitor. The parent's
  -- invitation replaces that entry.
  delete from public.family_members
  where family_id = v_inv.family_id and user_id = auth.uid() and is_pending;
  if exists (select 1 from public.family_members where family_id = v_inv.family_id and user_id = auth.uid()) then
    raise exception 'You are already a member of this family.' using errcode = '23505';
  end if;

  if v_inv.member_id is not null then
    update public.family_members set user_id = auth.uid()
    where id = v_inv.member_id and user_id is null and is_active and role = v_inv.role;
    if not found then
      raise exception 'This invitation is no longer valid. Ask a parent for a new one.' using errcode = '22023';
    end if;
  else
    insert into public.family_members (family_id, user_id, role, full_name, relationship)
    values (v_inv.family_id, auth.uid(), v_inv.role, v_inv.full_name, v_inv.relationship);
  end if;

  update public.invitations set accepted_at = now() where id = v_inv.id;
  return v_inv.family_id;
end;
$$;

grant execute on function
  public.create_invitation(uuid, text, text, text, text, uuid),
  public.revoke_invitation(uuid), public.accept_invitation(text)
to authenticated;
grant execute on function public.get_invitation(text) to anon, authenticated;
