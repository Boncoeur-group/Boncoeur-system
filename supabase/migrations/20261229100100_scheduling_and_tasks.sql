-- ============================================================
-- Boncoeur Family — Personal schedules, family events, tasks
--
-- The schedule works in whole days. There are no planned hours.
-- Entries keep the order they were created in: every task and event
-- takes the next number from one shared sequence ("seq"), and
-- schedules are always sorted by date, then seq.
--
-- A task is stored once. The child's own list and the family schedule
-- are two ways of reading the same row.
-- ============================================================

create sequence private.schedule_seq;
grant usage on sequence private.schedule_seq to authenticated, service_role;

-- A parent's own schedule. The other parent sees an entry only when
-- its owner sets is_shared.
create table public.personal_schedules (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  member_id uuid not null,
  seq bigint not null default nextval('private.schedule_seq'),
  title text not null check (char_length(btrim(title)) between 1 and 150),
  description text check (char_length(description) <= 2000),
  category text not null default 'personal'
    check (category in ('work', 'business', 'meeting', 'appointment', 'medical', 'shopping', 'personal', 'other')),
  schedule_date date not null,
  is_done boolean not null default false,
  is_shared boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (member_id, family_id) references public.family_members(id, family_id) on delete cascade
);
create index personal_schedules_member_idx on public.personal_schedules (member_id, schedule_date);
create index personal_schedules_family_idx on public.personal_schedules (family_id, schedule_date);

create table public.family_events (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  seq bigint not null default nextval('private.schedule_seq'),
  title text not null check (char_length(btrim(title)) between 1 and 150),
  description text check (char_length(description) <= 2000),
  location text check (char_length(location) <= 200),
  category text not null default 'other'
    check (category in ('meeting', 'church', 'trip', 'birthday', 'cleaning', 'celebration', 'appointment', 'other')),
  event_date date not null,
  end_date date,
  is_important boolean not null default false,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, family_id),
  check (end_date is null or end_date >= event_date)
);
create index family_events_date_idx on public.family_events (family_id, event_date);

-- Nobody listed means the event is for everyone.
create table public.event_participants (
  event_id uuid not null,
  member_id uuid not null,
  family_id uuid not null,
  primary key (event_id, member_id),
  foreign key (event_id, family_id) references public.family_events(id, family_id) on delete cascade,
  foreign key (member_id, family_id) references public.family_members(id, family_id) on delete cascade
);
create index event_participants_member_idx on public.event_participants (member_id);

-- "Every Monday". The real task for each week is created from this by
-- ensure_repeating_tasks(), so each week can be ticked, moved or
-- cancelled without touching the others.
create table public.repeating_tasks (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  assigned_to uuid,
  title text not null check (char_length(btrim(title)) between 1 and 150),
  instructions text check (char_length(instructions) <= 2000),
  category text not null default 'chore'
    check (category in ('chore', 'homework', 'reading', 'health', 'faith', 'errand', 'other')),
  weekday smallint not null check (weekday between 0 and 6), -- 0 = Sunday, like JavaScript
  starts_on date not null,
  -- Weeks up to this date have already been created.
  generated_until date,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (id, family_id),
  foreign key (assigned_to, family_id) references public.family_members(id, family_id) on delete cascade
);
create index repeating_tasks_family_idx on public.repeating_tasks (family_id);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  seq bigint not null default nextval('private.schedule_seq'),
  -- Null means "Everyone": anyone in the household may do it.
  assigned_to uuid,
  title text not null check (char_length(btrim(title)) between 1 and 150),
  description text check (char_length(description) <= 2000),
  instructions text check (char_length(instructions) <= 2000),
  category text not null default 'chore'
    check (category in ('chore', 'homework', 'reading', 'health', 'faith', 'errand', 'other')),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  planned_date date not null,
  -- First date ever planned. Kept when a task is moved, for reports.
  original_date date not null,
  due_date date not null,
  repeating_id uuid references public.repeating_tasks(id) on delete set null,
  -- "Overdue" is never stored; task_overview works it out.
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'completed', 'cancelled')),
  completed_at timestamptz,
  -- Who really ticked it, which may not be the assigned child.
  completed_by uuid references public.profiles(id) on delete set null,
  completed_by_name text,
  verification_status text check (verification_status in ('awaiting', 'approved', 'rejected')),
  parent_comment text check (char_length(parent_comment) <= 1000),
  assigned_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, family_id),
  unique (repeating_id, original_date),
  check (due_date >= planned_date),
  check ((status = 'completed') = (completed_at is not null)),
  check ((status = 'completed') = (verification_status is not null and verification_status in ('awaiting', 'approved'))),
  foreign key (assigned_to, family_id) references public.family_members(id, family_id)
);
create index tasks_family_date_idx on public.tasks (family_id, planned_date, seq);
create index tasks_assignee_idx on public.tasks (assigned_to, planned_date);
create index tasks_open_due_idx on public.tasks (family_id, due_date) where status in ('pending', 'in_progress');

-- Every status change, one row each, never changed afterwards. The
-- name is copied in so history survives renames and removed accounts.
create table public.task_history (
  id bigint generated always as identity primary key,
  family_id uuid not null,
  task_id uuid not null,
  action text not null check (action in
    ('created', 'reassigned', 'started', 'completed', 'reopened', 'approved', 'rejected', 'cancelled', 'restored')),
  status text not null,
  user_id uuid references public.profiles(id) on delete set null,
  user_name text not null,
  scheduled_date date not null,
  comment text,
  created_at timestamptz not null default now(),
  foreign key (task_id, family_id) references public.tasks(id, family_id) on delete cascade
);
create index task_history_task_idx on public.task_history (task_id, id);
create index task_history_family_idx on public.task_history (family_id, created_at desc);

-- ---------- Rules ----------

create function private.my_name(p_family uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select full_name from public.family_members where family_id = p_family and user_id = auth.uid()),
    (select full_name from public.profiles where id = auth.uid()),
    'System');
$$;

create function private.guard_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.original_date := new.planned_date;
  else
    new.original_date := old.original_date;
    if old.status = 'completed' and new.status = 'completed'
       and (new.assigned_to, new.planned_date, new.due_date) is distinct from (old.assigned_to, old.planned_date, old.due_date) then
      raise exception 'A completed task cannot be moved or reassigned.' using errcode = '22023';
    end if;
  end if;
  if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    perform private.require_active_kid(new.family_id, new.assigned_to);
  end if;
  return new;
end;
$$;

create function private.require_active_kid(p_family uuid, p_member uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.family_members
    where id = p_member and family_id = p_family and role = 'kid' and is_active
  ) then
    raise exception 'Tasks can only be assigned to an active child of this family.' using errcode = '22023';
  end if;
end;
$$;

create function private.write_task_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_action text;
begin
  if tg_op = 'INSERT' then
    -- Weekly copies are created by the system, not by whoever opened the page.
    if new.repeating_id is null then v_action := 'created'; end if;
  elsif new.status = 'cancelled' and old.status <> 'cancelled' then v_action := 'cancelled';
  elsif old.status = 'cancelled' and new.status <> 'cancelled' then v_action := 'restored';
  elsif new.verification_status = 'rejected' and old.status = 'completed' then v_action := 'rejected';
  elsif new.status = 'completed' and old.status <> 'completed' then v_action := 'completed';
  elsif new.verification_status = 'approved' and old.verification_status = 'awaiting' then v_action := 'approved';
  elsif new.status <> old.status and new.status = 'in_progress' and old.status = 'pending' then v_action := 'started';
  elsif new.status <> old.status then v_action := 'reopened';
  elsif new.assigned_to is distinct from old.assigned_to then v_action := 'reassigned';
  end if;
  if v_action is not null then
    insert into public.task_history (family_id, task_id, action, status, user_id, user_name, scheduled_date, comment)
    values (new.family_id, new.id, v_action, new.status, auth.uid(), private.my_name(new.family_id), new.original_date,
            case when v_action in ('approved', 'rejected') then new.parent_comment end);
  end if;
  return null;
end;
$$;

create trigger guard before insert or update on public.tasks for each row execute function private.guard_task();
create trigger touch before update on public.tasks for each row execute function private.touch_updated_at();
create trigger history after insert or update on public.tasks for each row execute function private.write_task_history();
create trigger touch before update on public.family_events for each row execute function private.touch_updated_at();
create trigger touch before update on public.personal_schedules for each row execute function private.touch_updated_at();

-- ---------- Row Level Security ----------

alter table public.personal_schedules enable row level security;
alter table public.family_events enable row level security;
alter table public.event_participants enable row level security;
alter table public.repeating_tasks enable row level security;
alter table public.tasks enable row level security;
alter table public.task_history enable row level security;

create policy "parents read own or shared" on public.personal_schedules
  for select to authenticated using (
    private.is_parent(family_id) and (is_shared or member_id = private.my_member_id(family_id)));
create policy "parents add own" on public.personal_schedules
  for insert to authenticated with check (
    private.is_parent(family_id) and member_id = private.my_member_id(family_id));
create policy "parents update own" on public.personal_schedules
  for update to authenticated
  using (private.is_parent(family_id) and member_id = private.my_member_id(family_id))
  with check (private.is_parent(family_id) and member_id = private.my_member_id(family_id));
create policy "parents delete own" on public.personal_schedules
  for delete to authenticated using (
    private.is_parent(family_id) and member_id = private.my_member_id(family_id));

-- The family schedule is for parents and kids. Visitors get none of it.
create policy "household read events" on public.family_events
  for select to authenticated using (private.is_household(family_id));
create policy "parents add events" on public.family_events
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents update events" on public.family_events
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
create policy "parents delete events" on public.family_events
  for delete to authenticated using (private.is_parent(family_id));

create policy "household read participants" on public.event_participants
  for select to authenticated using (private.is_household(family_id));
create policy "parents add participants" on public.event_participants
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents remove participants" on public.event_participants
  for delete to authenticated using (private.is_parent(family_id));

create policy "parents read repeating" on public.repeating_tasks
  for select to authenticated using (private.is_parent(family_id));

-- Siblings never read each other's rows here. They get a few safe
-- columns through get_family_schedule() instead.
create policy "read tasks" on public.tasks
  for select to authenticated using (
    private.is_parent(family_id)
    or (private.my_role(family_id) = 'kid'
        and (assigned_to is null or assigned_to = private.my_member_id(family_id))));
create policy "parents assign tasks" on public.tasks
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents edit tasks" on public.tasks
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
-- Anything ever completed is history and stays, even once reopened.
create policy "parents delete open tasks" on public.tasks
  for delete to authenticated using (
    private.is_parent(family_id) and status <> 'completed'
    and not exists (select 1 from public.task_history h where h.task_id = tasks.id and h.action = 'completed'));

create policy "read task history" on public.task_history
  for select to authenticated using (exists (select 1 from public.tasks t where t.id = task_id));

grant select on public.personal_schedules, public.family_events, public.event_participants,
  public.repeating_tasks, public.tasks, public.task_history to authenticated;
grant insert (family_id, member_id, title, description, category, schedule_date, is_shared),
  update (title, description, category, schedule_date, is_done, is_shared), delete
  on public.personal_schedules to authenticated;
grant insert (family_id, title, description, location, category, event_date, end_date, is_important),
  update (title, description, location, category, event_date, end_date, is_important), delete
  on public.family_events to authenticated;
grant insert, delete on public.event_participants to authenticated;
-- seq, status, completion and verification columns are left out: they
-- only change through the functions below.
grant insert (family_id, assigned_to, title, description, instructions, category, priority, planned_date, due_date),
  update (assigned_to, title, description, instructions, category, priority, planned_date, due_date), delete
  on public.tasks to authenticated;

-- ---------- Overdue, worked out when read ----------

create view public.task_overview with (security_invoker = true) as
select t.*,
  case when t.status in ('pending', 'in_progress') and t.due_date < private.family_today(t.family_id)
       then 'overdue' else t.status end as display_status,
  case when t.status in ('pending', 'in_progress')
       then greatest(private.family_today(t.family_id) - t.due_date, 0) else 0 end as days_overdue
from public.tasks t;
grant select on public.task_overview to authenticated;

-- ---------- Task status ----------

-- The assigned child, anyone in the household for an "Everyone" task,
-- or a parent on a child's behalf. auth.uid() is what gets recorded,
-- so a parent ticking a box is never credited to the child.
create function public.set_task_status(p_task_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task public.tasks;
  v_parent boolean;
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  v_parent := private.is_parent(v_task.family_id);
  if not found or not (v_parent or (
    private.my_role(v_task.family_id) = 'kid'
    and coalesce(v_task.assigned_to = private.my_member_id(v_task.family_id), true)
  )) then
    raise exception 'Task not found.' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('pending', 'in_progress', 'completed') then
    raise exception 'Invalid status.' using errcode = '22023';
  end if;
  if v_task.status = p_status then return; end if;
  if v_task.status = 'cancelled' then
    raise exception 'This task was cancelled.' using errcode = '22023';
  end if;
  if v_task.status = 'completed' and not v_parent then
    if v_task.verification_status = 'approved' then
      raise exception 'This task has already been approved.' using errcode = '22023';
    end if;
    if v_task.completed_by is distinct from auth.uid() then
      raise exception 'Only the person who completed this task, or a parent, can undo it.' using errcode = '42501';
    end if;
  end if;

  update public.tasks set
    status = p_status,
    completed_at = case when p_status = 'completed' then now() end,
    completed_by = case when p_status = 'completed' then auth.uid() end,
    completed_by_name = case when p_status = 'completed' then private.my_name(family_id) end,
    verification_status = case when p_status = 'completed' then 'awaiting' end,
    parent_comment = case when p_status = 'completed' then null else parent_comment end
  where id = p_task_id;
end;
$$;

create function public.verify_task(p_task_id uuid, p_approve boolean, p_comment text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_task public.tasks;
  v_comment text := nullif(btrim(p_comment), '');
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  perform private.require_parent(v_task.family_id);
  if v_task.verification_status is distinct from 'awaiting' then
    raise exception 'This task is not waiting for verification.' using errcode = '22023';
  end if;
  if p_approve is null then
    raise exception 'Choose approve or reject.' using errcode = '22023';
  end if;
  if p_approve then
    update public.tasks set verification_status = 'approved', parent_comment = v_comment where id = p_task_id;
  else
    if v_comment is null then
      raise exception 'Please give a reason so the child knows what to improve.' using errcode = '22023';
    end if;
    update public.tasks set status = 'pending', completed_at = null, completed_by = null, completed_by_name = null,
      verification_status = 'rejected', parent_comment = v_comment where id = p_task_id;
  end if;
end;
$$;

create function public.set_task_cancelled(p_task_id uuid, p_cancelled boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_task public.tasks;
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  perform private.require_parent(v_task.family_id);
  if v_task.status = 'completed' then
    raise exception 'A completed task cannot be cancelled.' using errcode = '22023';
  end if;
  update public.tasks set status = case when p_cancelled then 'cancelled' else 'pending' end,
    verification_status = null
  where id = p_task_id and (status = 'cancelled') is distinct from p_cancelled;
end;
$$;

-- ---------- Repeating tasks ----------

create function private.generate_repeating(p_family uuid, p_until date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- The lock stops two people opening the app together from racing.
  perform 1 from public.repeating_tasks where family_id = p_family order by id for update;
  insert into public.tasks (family_id, assigned_to, title, instructions, category, planned_date, original_date, due_date, repeating_id, assigned_by)
  select r.family_id, r.assigned_to, r.title, r.instructions, r.category, d::date, d::date, d::date, r.id, r.created_by
  from public.repeating_tasks r
  cross join lateral generate_series(
    greatest(r.starts_on, r.generated_until + 1)::timestamp, p_until::timestamp, interval '1 day') d
  left join public.family_members m on m.id = r.assigned_to
  where r.family_id = p_family and extract(dow from d) = r.weekday
    and (r.assigned_to is null or (m.is_active and m.role = 'kid'))
  order by d, r.created_at
  on conflict (repeating_id, original_date) do nothing;
  update public.repeating_tasks set generated_until = greatest(generated_until, p_until) where family_id = p_family;
end;
$$;

-- Called when a schedule is opened. Creates the coming two weeks.
create function public.ensure_repeating_tasks(p_family_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_until date := private.family_today(p_family_id) + 14;
begin
  if not private.is_household(p_family_id) then return; end if;
  if exists (select 1 from public.repeating_tasks
             where family_id = p_family_id and coalesce(generated_until, '-infinity') < v_until) then
    perform private.generate_repeating(p_family_id, v_until);
  end if;
end;
$$;

-- Adds (p_id null), changes, or removes a repeating task. Changes apply
-- from tomorrow; days that were already touched or passed are kept.
create function public.save_repeating_task(
  p_family_id uuid, p_id uuid, p_title text, p_weekday integer, p_assigned_to uuid, p_category text, p_instructions text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := p_id;
  v_today date := private.family_today(p_family_id);
begin
  perform private.require_parent(p_family_id);
  if p_assigned_to is not null then perform private.require_active_kid(p_family_id, p_assigned_to); end if;
  if v_id is null then
    insert into public.repeating_tasks (family_id, assigned_to, title, instructions, category, weekday, starts_on)
    values (p_family_id, p_assigned_to, btrim(p_title), nullif(btrim(p_instructions), ''), p_category, p_weekday, v_today)
    returning id into v_id;
  else
    update public.repeating_tasks set assigned_to = p_assigned_to, title = btrim(p_title),
      instructions = nullif(btrim(p_instructions), ''), category = p_category, weekday = p_weekday, generated_until = v_today
    where id = p_id and family_id = p_family_id;
    if not found then raise exception 'Repeating task not found.' using errcode = '22023'; end if;
    perform private.clear_future_repeats(p_id, v_today);
  end if;
  perform private.generate_repeating(p_family_id, v_today + 14);
  return v_id;
end;
$$;

create function private.clear_future_repeats(p_id uuid, p_today date) returns void
language sql security definer set search_path = '' as $$
  delete from public.tasks t where t.repeating_id = p_id and t.planned_date > p_today
    and t.status = 'pending' and t.planned_date = t.original_date
    and not exists (select 1 from public.task_history h where h.task_id = t.id);
$$;

create function public.delete_repeating_task(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  select family_id into v_family from public.repeating_tasks where id = p_id;
  perform private.require_parent(v_family);
  perform private.clear_future_repeats(p_id, private.family_today(v_family));
  delete from public.repeating_tasks where id = p_id;
end;
$$;

-- ---------- Family schedule ----------
-- Events + tasks + birthdays for parents and kids. Task rows carry only
-- what siblings may see: no description, instructions or comments.
-- can_tick says whether the caller may tick or untick the row.

create function public.get_family_schedule(p_family_id uuid, p_from date, p_to date)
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
    select 'event'::text, e.id, e.seq as s, e.title, e.event_date as d, coalesce(e.end_date, e.event_date), e.category,
      null::uuid,
      coalesce((select string_agg(m.full_name, ', ' order by m.full_name)
                from public.event_participants p join public.family_members m on m.id = p.member_id
                where p.event_id = e.id), 'Everyone'),
      null::text, null::text, null::text, null::timestamptz, e.location, e.is_important, false
    from public.family_events e
    where e.family_id = p_family_id and e.event_date <= p_to and coalesce(e.end_date, e.event_date) >= p_from
    union all
    select 'task', t.id, t.seq, t.title, t.planned_date, t.planned_date, t.category, t.assigned_to,
      coalesce(m.full_name, 'Everyone'),
      case when t.status in ('pending', 'in_progress') and t.due_date < v_today then 'overdue' else t.status end,
      case when v_parent or t.assigned_to is null or t.assigned_to = v_me then t.verification_status end,
      t.completed_by_name, t.completed_at, null, false,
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

grant execute on function
  public.set_task_status(uuid, text), public.verify_task(uuid, boolean, text),
  public.set_task_cancelled(uuid, boolean), public.get_family_schedule(uuid, date, date),
  public.ensure_repeating_tasks(uuid), public.delete_repeating_task(uuid),
  public.save_repeating_task(uuid, uuid, text, integer, uuid, text, text)
to authenticated;
