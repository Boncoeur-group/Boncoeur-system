-- ============================================================
-- Boncoeur Family — Published reports and first-time family setup
-- ============================================================

-- A published report is a snapshot of TOTALS taken on the server. Kids
-- and visitors read the snapshot, never the live data. It contains no
-- child's name and no personal schedule. Money cannot be published at
-- all: petty cash and savings belong to parents only.
create table public.report_publications (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  kind text not null check (kind in ('activity', 'family')),
  title text not null check (char_length(btrim(title)) between 1 and 150),
  period_start date not null,
  period_end date not null,
  audience text not null check (audience in ('kids', 'visitors')),
  snapshot jsonb not null,
  published_by uuid default auth.uid() references public.profiles(id) on delete set null,
  published_at timestamptz not null default now(),
  check (period_end >= period_start)
);
create index report_publications_family_idx on public.report_publications (family_id, published_at desc);

alter table public.report_publications enable row level security;
create policy "read published reports" on public.report_publications
  for select to authenticated using (
    private.is_household(family_id) or (audience = 'visitors' and private.is_member(family_id)));
create policy "parents unpublish" on public.report_publications
  for delete to authenticated using (private.is_parent(family_id));
grant select, delete on public.report_publications to authenticated;

create function public.publish_report(
  p_family_id uuid, p_kind text, p_title text, p_from date, p_to date, p_audience text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := private.family_today(p_family_id);
  v_snapshot jsonb;
  v_id uuid;
begin
  perform private.require_parent(p_family_id);
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a valid date range.' using errcode = '22023';
  end if;

  if p_kind = 'activity' then
    select jsonb_build_object(
      'planned', count(*) filter (where original_date <= v_today or status = 'completed'),
      'completed', count(*) filter (where status = 'completed'),
      'pending', count(*) filter (where original_date <= v_today and status <> 'completed' and due_date >= v_today),
      'overdue', count(*) filter (where original_date <= v_today and status <> 'completed' and due_date < v_today))
    into v_snapshot
    from public.tasks
    where family_id = p_family_id and status <> 'cancelled' and original_date between p_from and p_to;
  elsif p_kind = 'family' then
    select jsonb_build_object(
      'events_by_month', coalesce((
        select jsonb_agg(jsonb_build_object('month', month, 'count', n) order by month) from (
          select to_char(event_date, 'YYYY-MM') as month, count(*) as n from public.family_events
          where family_id = p_family_id and event_date between p_from and p_to group by 1) x), '[]'),
      'achievements', (
        select count(*) from public.member_achievements
        where family_id = p_family_id and status = 'awarded' and awarded_on between p_from and p_to))
      -- Visitors have no schedule access, so they never get event names.
      || case when p_audience = 'kids' then jsonb_build_object('important_events', coalesce((
        select jsonb_agg(jsonb_build_object('title', title, 'date', event_date) order by event_date)
        from public.family_events
        where family_id = p_family_id and is_important and event_date between p_from and p_to), '[]')) else '{}' end
    into v_snapshot;
  end if;

  insert into public.report_publications (family_id, kind, title, period_start, period_end, audience, snapshot)
  values (p_family_id, p_kind, btrim(p_title), p_from, p_to, p_audience, coalesce(v_snapshot, '{}'))
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------- First-time setup ----------
-- The only way to become a parent without another parent's say-so is a
-- one-time setup code. It can only be made by whoever controls the
-- database (Supabase dashboard > SQL Editor):
--
--     select private.new_setup_code();
--
-- Only its hash is stored, it works once, and it expires in 7 days.

create table private.setup_codes (
  code_hash text primary key,
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz,
  used_by uuid
);

create function private.new_setup_code() returns text
language plpgsql set search_path = '' as $$
declare v_code text := replace(gen_random_uuid()::text, '-', '');
begin
  insert into private.setup_codes (code_hash) values (private.hash_token(v_code));
  return v_code;
end;
$$;

create function public.create_family(
  p_setup_code text, p_name text, p_full_name text, p_relationship text,
  p_currency text default 'RWF', p_timezone text default 'Africa/Kigali'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  if auth.uid() is null then
    raise exception 'Please log in first.' using errcode = '42501';
  end if;
  if exists (select 1 from public.family_members where user_id = auth.uid() and role in ('parent', 'kid')) then
    raise exception 'You already belong to a family.' using errcode = '23505';
  end if;
  update private.setup_codes set used_at = now(), used_by = auth.uid()
  where code_hash = private.hash_token(btrim(p_setup_code)) and used_at is null and expires_at > now();
  if not found then
    raise exception 'This setup code is not valid.' using errcode = '42501';
  end if;

  insert into public.families (name, currency, timezone)
  values (btrim(p_name), p_currency, p_timezone) returning id into v_family;
  insert into public.family_members (family_id, user_id, role, full_name, relationship)
  values (v_family, auth.uid(), 'parent', btrim(p_full_name), p_relationship);

  insert into public.petty_cash_accounts (family_id, currency) values (v_family, p_currency);
  insert into public.savings_accounts (family_id, currency) values (v_family, p_currency);
  insert into public.expense_categories (family_id, name)
  select v_family, unnest(array['Groceries', 'Transport', 'School', 'Health', 'Household', 'Utilities', 'Church and giving', 'Other']);
  insert into public.photo_categories (family_id, name)
  select v_family, unnest(array['Marriage', 'General Gallery', 'Birthdays', 'Family Trips', 'Children', 'Celebrations', 'Achievements', 'Special Occasions']);
  insert into public.achievements (family_id, title, description, rule) values
    (v_family, 'Full week', 'Completed all assigned activities for a week.', 'full_week'),
    (v_family, 'Good daily routine', 'Maintained a good daily routine.', null),
    (v_family, 'Personal goal', 'Achieved a personal goal.', null),
    (v_family, 'Special responsibility', 'Completed a special family responsibility.', null);
  return v_family;
end;
$$;

grant execute on function
  public.publish_report(uuid, text, text, date, date, text),
  public.create_family(text, text, text, text, text, text)
to authenticated;
