-- ============================================================
-- Boncoeur Family — Achievements, performance, announcements,
-- notifications
-- ============================================================

-- The kinds of achievement a family uses.
create table public.achievements (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  description text check (char_length(description) <= 1000),
  -- Set when suggest_achievements() may propose it.
  rule text check (rule in ('full_week')),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (id, family_id)
);
create index achievements_family_idx on public.achievements (family_id);

-- Who earned what. No member means the whole family (a milestone).
create table public.member_achievements (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  achievement_id uuid not null,
  member_id uuid,
  status text not null default 'awarded' check (status in ('suggested', 'awarded', 'dismissed')),
  note text check (char_length(note) <= 1000),
  awarded_on date not null default current_date,
  period_start date,
  awarded_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  -- One suggestion per child, achievement and week, even if dismissed.
  unique (achievement_id, member_id, period_start),
  foreign key (achievement_id, family_id) references public.achievements(id, family_id) on delete cascade,
  foreign key (member_id, family_id) references public.family_members(id, family_id) on delete cascade
);
create index member_achievements_member_idx on public.member_achievements (member_id, awarded_on desc);
create index member_achievements_family_idx on public.member_achievements (family_id, awarded_on desc);

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 150),
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  is_important boolean not null default false,
  is_published boolean not null default true,
  visibility text not null default 'family' check (visibility in ('family', 'visitors')),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index announcements_family_idx on public.announcements (family_id, created_at desc);
create trigger touch before update on public.announcements for each row execute function private.touch_updated_at();

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

-- ---------- Row Level Security ----------

alter table public.achievements enable row level security;
alter table public.member_achievements enable row level security;
alter table public.announcements enable row level security;
alter table public.notifications enable row level security;

create policy "household read achievements" on public.achievements
  for select to authenticated using (private.is_household(family_id));
create policy "parents add achievements" on public.achievements
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents update achievements" on public.achievements
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
create policy "parents delete achievements" on public.achievements
  for delete to authenticated using (private.is_parent(family_id));

-- Kids see their own awards and family milestones, never suggestions.
create policy "read awards" on public.member_achievements
  for select to authenticated using (
    private.is_parent(family_id)
    or (status = 'awarded' and private.is_household(family_id)
        and (member_id is null or member_id = private.my_member_id(family_id))));
create policy "parents add awards" on public.member_achievements
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents update awards" on public.member_achievements
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
create policy "parents delete awards" on public.member_achievements
  for delete to authenticated using (private.is_parent(family_id));

create policy "read announcements" on public.announcements
  for select to authenticated using (
    private.is_parent(family_id)
    or (is_published and private.is_household(family_id))
    or (is_published and visibility = 'visitors' and private.is_member(family_id)));
create policy "parents add announcements" on public.announcements
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents update announcements" on public.announcements
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
create policy "parents delete announcements" on public.announcements
  for delete to authenticated using (private.is_parent(family_id));

create policy "own notifications read" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()) and private.is_member(family_id));
create policy "own notifications update" on public.notifications
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select on public.achievements, public.member_achievements, public.announcements, public.notifications to authenticated;
grant insert (family_id, title, description), update (title, description), delete on public.achievements to authenticated;
grant insert (family_id, achievement_id, member_id, note, awarded_on), update (status, note, awarded_on), delete
  on public.member_achievements to authenticated;
grant insert (family_id, title, body, is_important, is_published, visibility),
  update (title, body, is_important, is_published, visibility), delete on public.announcements to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- ---------- Performance ----------
-- Counts tasks by the date they were ORIGINALLY planned. Cancelled
-- tasks never count, and future tasks only count once completed, so
-- they cannot lower anyone's percentage. "Everyone" tasks belong to no
-- single member and are left out here.

create function public.get_member_performance(p_family_id uuid, p_from date, p_to date)
returns table (
  member_id uuid, total bigint, completed bigint, pending bigint, overdue bigint, upcoming bigint,
  achievement_count bigint, completion_percent numeric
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
    (select count(*) from public.member_achievements a
     where a.member_id = m.id and a.status = 'awarded' and a.awarded_on between p_from and p_to),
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

-- Proposes "full week" awards for last week. A parent still has to
-- approve each one before the child sees it.
create function public.suggest_achievements(p_family_id uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_week date;
  v_count integer;
begin
  perform private.require_parent(p_family_id);
  v_week := date_trunc('week', private.family_today(p_family_id)::timestamp)::date - 7;
  insert into public.member_achievements (family_id, achievement_id, member_id, status, awarded_on, period_start, awarded_by)
  select p_family_id, a.id, t.assigned_to, 'suggested', v_week + 6, v_week, null
  from public.achievements a
  join public.tasks t on t.family_id = a.family_id
  join public.family_members m on m.id = t.assigned_to and m.is_active and m.role = 'kid'
  where a.family_id = p_family_id and a.rule = 'full_week'
    and t.original_date between v_week and v_week + 6 and t.status <> 'cancelled'
  group by a.id, t.assigned_to
  having bool_and(t.verification_status is not distinct from 'approved')
  on conflict (achievement_id, member_id, period_start) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

grant execute on function
  public.get_member_performance(uuid, date, date), public.suggest_achievements(uuid)
to authenticated;

-- ---------- Notifications ----------

create function private.notify_parents(p_family uuid, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (family_id, user_id, title, body, link)
  select p_family, user_id, p_title, p_body, p_link from public.family_members
  where family_id = p_family and role = 'parent' and is_active and user_id is not null
    and user_id is distinct from auth.uid();
$$;

create function private.notify_member(p_member uuid, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (family_id, user_id, title, body, link)
  select family_id, user_id, p_title, p_body, p_link from public.family_members
  where id = p_member and is_active and user_id is not null and user_id is distinct from auth.uid();
$$;

create function private.notify_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to then
    if new.repeating_id is null then
      perform private.notify_member(new.assigned_to, 'New task for you', new.title, 'tasks.html');
    end if;
  elsif new.verification_status is distinct from old.verification_status then
    if new.verification_status = 'awaiting' then
      perform private.notify_parents(new.family_id, 'Task ready to check', new.title, 'tasks.html');
    elsif new.verification_status = 'approved' then
      perform private.notify_member(new.assigned_to, 'Well done, task approved', new.title, 'tasks.html');
    elsif new.verification_status = 'rejected' then
      perform private.notify_member(new.assigned_to, 'A task needs another try', new.title, 'tasks.html');
    end if;
  end if;
  return null;
end;
$$;
create trigger notify after insert or update on public.tasks for each row execute function private.notify_task();

create function private.notify_award() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'awarded' and (tg_op = 'INSERT' or old.status <> 'awarded') then
    perform private.notify_member(new.member_id, 'You earned an achievement',
      (select title from public.achievements where id = new.achievement_id), 'achievements.html');
  end if;
  return null;
end;
$$;
create trigger notify after insert or update on public.member_achievements for each row execute function private.notify_award();

create function private.notify_announcement() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_published and (tg_op = 'INSERT' or not old.is_published) then
    insert into public.notifications (family_id, user_id, title, body, link)
    select new.family_id, user_id, 'New announcement', new.title, 'announcements.html'
    from public.family_members
    where family_id = new.family_id and is_active and user_id is not null
      and user_id is distinct from auth.uid()
      and (role <> 'visitor' or new.visibility = 'visitors');
  end if;
  return null;
end;
$$;
create trigger notify after insert or update on public.announcements for each row execute function private.notify_announcement();

create function private.notify_registration() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.notify_parents(new.family_id, 'Someone is waiting to join', new.full_name, 'members.html');
  return null;
end;
$$;
create trigger notify after insert on public.family_members
  for each row when (new.is_pending) execute function private.notify_registration();

-- Live updates. Realtime applies the same RLS policies.
alter publication supabase_realtime add table public.tasks, public.announcements, public.notifications;
