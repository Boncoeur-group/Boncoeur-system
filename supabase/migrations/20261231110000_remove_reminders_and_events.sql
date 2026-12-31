-- ==========================================================
-- Remove reminders and family events
--
-- Both features are gone for good, WITH THEIR DATA. Birthdays stay on
-- the schedule: they come from the members' dates of birth. The
-- functions these features shared with others are rebuilt without them.
-- ==========================================================

-- ---------- The schedule: tasks and birthdays ----------

create or replace function public.get_family_schedule(p_family_id uuid, p_from date, p_to date)
returns table (
  item_type text, item_id uuid, seq bigint, title text, item_date date, end_date date, category text,
  member_id uuid, assigned_name text, status text, verification_status text,
  completed_by_name text, completed_at timestamptz, location text, is_important boolean, can_tick boolean
)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_today date := private.family_today(p_family_id);
  v_parent boolean := private.is_parent(p_family_id);
  v_me uuid := private.my_member_id(p_family_id);
begin
  if not private.is_household(p_family_id) then
    raise exception 'The family schedule is for parents and kids.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Choose a date range of up to 400 days.' using errcode = '22023';
  end if;

  return query
  select * from (
    select 'task'::text, t.id, t.seq as s, t.title, t.planned_date as d, t.planned_date, t.category, t.assigned_to,
      coalesce(m.full_name, 'Everyone'),
      case when t.status in ('pending', 'in_progress') and t.due_date < v_today then 'overdue' else t.status end,
      case when v_parent or t.assigned_to is null or t.assigned_to = v_me then t.verification_status end,
      t.completed_by_name, t.completed_at, null::text, false,
      v_parent or (coalesce(t.assigned_to = v_me, true)
        and (t.status <> 'completed' or (t.verification_status = 'awaiting' and t.completed_by = auth.uid())))
    from public.tasks t left join public.family_members m on m.id = t.assigned_to
    where t.family_id = p_family_id and t.planned_date between p_from and p_to and t.status <> 'cancelled'
    union all
    select 'birthday', m.id, null, m.full_name || '''s birthday', b.d, b.d, 'birthday',
      m.id, m.full_name, null, null, null, null, null, true, false
    from public.family_members m
    cross join lateral generate_series(extract(year from p_from)::int, extract(year from p_to)::int) y
    cross join lateral (
      select (m.date_of_birth + make_interval(years => y - extract(year from m.date_of_birth)::int))::date as d
    ) b
    where m.family_id = p_family_id and m.is_active and m.role <> 'visitor'
      and m.date_of_birth is not null and b.d between p_from and p_to and b.d >= m.date_of_birth
  ) items
  order by d, s nulls last;
end;
$$;

-- ---------- Removing a member ----------

create or replace function public.remove_member(p_member_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_member public.family_members;
begin
  select * into v_member from public.family_members where id = p_member_id for update;
  -- Same answer for "no such person" and "not your family".
  if not found or not private.is_parent(v_member.family_id) then
    raise exception 'Only a parent of this family can remove members.' using errcode = '42501';
  end if;
  if v_member.user_id = auth.uid() then
    raise exception 'You can''t remove yourself. Ask another parent to do it.' using errcode = '22023';
  end if;

  perform set_config('boncoeur.removing_member', 'on', true);
  delete from public.tasks where assigned_to = v_member.id;
  delete from public.repeating_tasks where assigned_to = v_member.id;
  delete from public.personal_schedules where member_id = v_member.id;
  delete from public.invitations i
  where i.family_id = v_member.family_id
    and i.email = (select lower(u.email) from auth.users u where u.id = v_member.user_id);
  perform set_config('boncoeur.removing_member', 'off', true);

  -- The rest follows by itself. keep_one_parent still applies.
  delete from public.family_members where id = v_member.id;
  -- The login goes too, unless it is still used in another family.
  if v_member.user_id is not null
    and not exists (select 1 from public.family_members where user_id = v_member.user_id) then
    -- Clears "created by" on shared records, which is not worth logging.
    perform set_config('boncoeur.removing_member', 'on', true);
    delete from auth.users where id = v_member.user_id;
    perform set_config('boncoeur.removing_member', 'off', true);
  end if;
end;
$$;

-- ---------- Published reports: activities only ----------
-- The family life report listed nothing but events.

delete from public.report_publications where kind = 'family';
alter table public.report_publications
  drop constraint report_publications_kind_check,
  add constraint report_publications_kind_check check (kind = 'activity');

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

  select jsonb_build_object(
    'planned', count(*) filter (where original_date <= v_today or status = 'completed'),
    'completed', count(*) filter (where status = 'completed'),
    'pending', count(*) filter (where original_date <= v_today and status <> 'completed' and due_date >= v_today),
    'overdue', count(*) filter (where original_date <= v_today and status <> 'completed' and due_date < v_today))
  into v_snapshot
  from public.tasks
  where family_id = p_family_id and status <> 'cancelled' and original_date between p_from and p_to;

  -- The table refuses any other kind, such as money.
  insert into public.report_publications (family_id, kind, title, period_start, period_end, audience, snapshot)
  values (p_family_id, p_kind, btrim(p_title), p_from, p_to, p_audience, v_snapshot)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------- Tables and functions ----------

drop function public.get_my_reminders(uuid), public.set_reminder_status(uuid, text);
drop table public.reminders;
drop function private.notify_reminder(), private.can_manage_reminder(uuid, uuid, uuid), private.is_household_member(uuid, uuid);
drop table public.event_participants, public.family_events;

-- ---------- What they left elsewhere ----------

delete from public.notifications where link = 'reminders.html';
delete from public.activity_logs
where module = 'Reminders' or (module = 'Family schedule' and description ~ '^(Created|Updated|Deleted) event "');
