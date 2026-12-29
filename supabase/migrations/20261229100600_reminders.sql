-- ============================================================
-- Boncoeur Family — Reminders
--
-- Each reminder belongs to one member, so everyone can complete or
-- dismiss their own. "Remind everyone" creates one per person.
-- ============================================================

create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  target_member_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 150),
  description text check (char_length(btrim(description)) between 1 and 1000),
  remind_on date not null,
  task_id uuid,
  event_id uuid,
  status text not null default 'active' check (status in ('active', 'completed', 'dismissed')),
  status_changed_at timestamptz,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (target_member_id, family_id) references public.family_members(id, family_id) on delete cascade,
  foreign key (task_id, family_id) references public.tasks(id, family_id) on delete cascade,
  foreign key (event_id, family_id) references public.family_events(id, family_id) on delete cascade
);
create index reminders_target_idx on public.reminders (target_member_id, status, remind_on);
create index reminders_family_idx on public.reminders (family_id, remind_on);
create index reminders_task_idx on public.reminders (task_id);
create index reminders_event_idx on public.reminders (event_id);
create trigger touch before update on public.reminders for each row execute function private.touch_updated_at();

-- A parent sees reminders for themselves, for any child, and those they
-- created. One parent's own reminders stay private from the other.
create function private.can_manage_reminder(p_family uuid, p_target uuid, p_creator uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_parent(p_family) and (
    p_creator = auth.uid() or p_target = private.my_member_id(p_family)
    or exists (select 1 from public.family_members where id = p_target and role = 'kid'));
$$;
create function private.is_household_member(p_family uuid, p_member uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.family_members
    where id = p_member and family_id = p_family and is_active and role in ('parent', 'kid'));
$$;
grant execute on function private.can_manage_reminder(uuid, uuid, uuid), private.is_household_member(uuid, uuid) to authenticated;

alter table public.reminders enable row level security;
create policy "read reminders" on public.reminders
  for select to authenticated using (
    private.can_manage_reminder(family_id, target_member_id, created_by)
    or (private.is_household(family_id) and target_member_id = private.my_member_id(family_id)));
create policy "parents add reminders" on public.reminders
  for insert to authenticated with check (
    private.is_parent(family_id) and private.is_household_member(family_id, target_member_id));
create policy "parents update reminders" on public.reminders
  for update to authenticated using (private.can_manage_reminder(family_id, target_member_id, created_by))
  with check (private.can_manage_reminder(family_id, target_member_id, created_by));
create policy "parents delete reminders" on public.reminders
  for delete to authenticated using (private.can_manage_reminder(family_id, target_member_id, created_by));

grant select on public.reminders to authenticated;
grant insert (family_id, target_member_id, title, description, remind_on, task_id, event_id),
  update (title, description, remind_on), delete on public.reminders to authenticated;

create function public.set_reminder_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_reminder public.reminders;
begin
  select * into v_reminder from public.reminders where id = p_id for update;
  if not found or not (
    private.can_manage_reminder(v_reminder.family_id, v_reminder.target_member_id, v_reminder.created_by)
    or (private.is_household(v_reminder.family_id) and v_reminder.target_member_id = private.my_member_id(v_reminder.family_id))
  ) then
    raise exception 'Reminder not found.' using errcode = '42501';
  end if;
  update public.reminders set status = p_status, status_changed_at = now() where id = p_id;
end;
$$;

create function private.notify_reminder() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.notify_member(new.target_member_id, 'New reminder', new.title, 'reminders.html');
  return null;
end;
$$;
create trigger notify after insert on public.reminders for each row execute function private.notify_reminder();

-- Everything the dashboard's reminder card needs for the logged-in
-- person: their reminders, tasks and events, nearest first.
create function public.get_my_reminders(p_family_id uuid)
returns table (kind text, item_id uuid, title text, item_date date, detail text, link text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_parent boolean := private.is_parent(p_family_id);
  v_me uuid := private.my_member_id(p_family_id);
  v_today date := private.family_today(p_family_id);
begin
  if not private.is_household(p_family_id) then
    raise exception 'Reminders are for parents and kids.' using errcode = '42501';
  end if;
  return query
  select * from (
    select 'reminder'::text, r.id, r.title, r.remind_on as d, r.description, 'reminders.html'::text
    from public.reminders r
    where r.target_member_id = v_me and r.status = 'active' and r.remind_on <= v_today + 14
    union all
    select case when t.due_date < v_today then 'overdue' when t.due_date <= v_today + 2 then 'due_soon' else 'upcoming' end,
      t.id, t.title, t.due_date, coalesce(m.full_name, 'Everyone'), 'tasks.html'
    from public.tasks t left join public.family_members m on m.id = t.assigned_to
    where t.family_id = p_family_id and t.status in ('pending', 'in_progress') and t.due_date <= v_today + 7
      and (v_parent or t.assigned_to is null or t.assigned_to = v_me)
    union all
    select 'to_verify', t.id, t.title, t.planned_date, 'Completed by ' || coalesce(t.completed_by_name, 'someone'), 'tasks.html'
    from public.tasks t
    where v_parent and t.family_id = p_family_id and t.verification_status = 'awaiting'
    union all
    select case when e.is_important then 'important' else 'event' end, e.id, e.title, greatest(e.event_date, v_today), e.location, 'schedule.html'
    from public.family_events e
    where e.family_id = p_family_id and coalesce(e.end_date, e.event_date) >= v_today
      and e.event_date <= v_today + case when e.is_important then 30 else 7 end
    union all
    select 'personal', s.id, s.title, s.schedule_date, null, 'my-schedule.html'
    from public.personal_schedules s
    where v_parent and s.member_id = v_me and not s.is_done and s.schedule_date between v_today and v_today + 7
  ) items
  order by d
  limit 100;
end;
$$;
grant execute on function public.set_reminder_status(uuid, text), public.get_my_reminders(uuid) to authenticated;
