-- ==========================================================
-- Remove achievements, savings, possessions and announcements
--
-- These four features are gone for good, WITH THEIR DATA. The functions
-- they shared with other features are rebuilt first without them.
-- Petty cash is separate and is not touched.
-- ==========================================================

-- ---------- Shared functions, without the four features ----------

drop function public.get_member_performance(uuid, date, date);
create function public.get_member_performance(p_family_id uuid, p_from date, p_to date)
returns table (
  member_id uuid, total bigint, completed bigint, pending bigint, overdue bigint, upcoming bigint,
  completion_percent numeric
)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_parent boolean := private.is_parent(p_family_id);
  v_me uuid := private.my_member_id(p_family_id);
  v_today date := private.family_today(p_family_id);
begin
  if not private.is_household(p_family_id) then
    raise exception 'Performance is private to the family.' using errcode = '42501';
  end if;
  return query
  select m.id, s.total, s.completed, s.total - s.completed - s.overdue, s.overdue, s.upcoming,
    round(100.0 * s.completed / nullif(s.total, 0))
  from public.family_members m
  cross join lateral (
    select
      count(*) filter (where t.original_date <= v_today or t.status = 'completed') as total,
      count(*) filter (where t.status = 'completed') as completed,
      count(*) filter (where t.original_date <= v_today and t.status <> 'completed' and t.due_date < v_today) as overdue,
      count(*) filter (where t.original_date > v_today and t.status <> 'completed') as upcoming
    from public.tasks t
    where t.assigned_to = m.id and t.status <> 'cancelled' and t.original_date between p_from and p_to
  ) s
  where m.family_id = p_family_id and m.is_active and m.role <> 'visitor' and (v_parent or m.id = v_me);
end;
$$;
grant execute on function public.get_member_performance(uuid, date, date) to authenticated;

create or replace function private.path_family(p_bucket text, p_name text) returns uuid
language sql immutable set search_path = '' as $$
  select case when p_name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
    || case p_bucket when 'family-media' then '(memories|members)' when 'family-documents' then 'documents' else 'none' end
    || '/[A-Za-z0-9._-]+$')
    then split_part(p_name, '/', 1)::uuid end;
$$;

create or replace function private.can_read_file(p_bucket text, p_name text) returns boolean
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
    else false end;
end;
$$;

create or replace function public.publish_report(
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
          where family_id = p_family_id and event_date between p_from and p_to group by 1) x), '[]'))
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

create or replace function public.create_family(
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
  insert into public.expense_categories (family_id, name)
  select v_family, unnest(array['Groceries', 'Transport', 'School', 'Health', 'Household', 'Utilities', 'Church and giving', 'Other']);
  insert into public.photo_categories (family_id, name)
  select v_family, unnest(array['Marriage', 'General Gallery', 'Birthdays', 'Family Trips', 'Children', 'Celebrations', 'Achievements', 'Special Occasions']);
  return v_family;
end;
$$;

create or replace function private.log_other() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'invitations' then
    if tg_op = 'INSERT' then
      perform private.log_activity(new.family_id, 'invited', 'Family members', 'Invited ' || new.full_name || ' (' || new.email || ') as ' || new.role, new.id);
    elsif new.accepted_at is not null and old.accepted_at is null then
      perform private.log_activity(new.family_id, 'joined', 'Family members', new.full_name || ' accepted their invitation', new.id);
    elsif new.revoked_at is not null and old.revoked_at is null then
      perform private.log_activity(new.family_id, 'cancelled', 'Family members', 'Cancelled the invitation for ' || new.full_name, new.id);
    end if;
  elsif tg_table_name = 'families' then
    if (new.name, new.timezone) is distinct from (old.name, old.timezone) then
      perform private.log_activity(new.id, 'updated', 'Settings', 'Changed the family settings', new.id);
    end if;
  end if;
  return null;
end;
$$;

-- ---------- Tables and functions ----------

drop function public.suggest_achievements(uuid);
drop table public.member_achievements, public.achievements;
drop function private.notify_award();

drop table public.announcements;
drop function private.notify_announcement();

drop table public.possession_photos, public.possessions;

drop function public.record_savings, public.reverse_savings, public.correct_savings,
  private.insert_savings, private.reverse_savings_row, private.check_savings, private.lock_savings;
drop view public.savings_ledger, public.savings_balances;
drop table public.savings_transactions, public.savings_accounts;

-- ---------- What they left elsewhere ----------

delete from public.notifications where link in ('achievements.html', 'savings.html', 'possessions.html', 'announcements.html');
delete from public.activity_logs where module in ('Achievements', 'Savings', 'Possessions', 'Announcements');
select set_config('boncoeur.removing_member', 'on', true); -- not worth logging
update public.report_publications set snapshot = snapshot - 'achievements' where snapshot ? 'achievements';
select set_config('boncoeur.removing_member', 'off', true);
