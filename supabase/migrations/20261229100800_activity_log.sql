-- ============================================================
-- Boncoeur Family — Activity log (parents only)
--
-- Written by database triggers, so an action is logged however it was
-- made. Nobody can add, change or delete entries through the app.
--
-- One parent's personal schedule and personal reminders are private
-- from the other, so those entries never include a title.
-- ============================================================

create table public.activity_logs (
  id bigint generated always as identity primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid,
  user_name text not null,
  action text not null,
  module text not null,
  description text not null,
  record_id uuid,
  -- Before and after, for money and membership changes.
  details jsonb,
  created_at timestamptz not null default now()
);
create index activity_logs_family_idx on public.activity_logs (family_id, id desc);
create index activity_logs_filter_idx on public.activity_logs (family_id, module, action, id desc);
create index activity_logs_user_idx on public.activity_logs (family_id, user_id, id desc);

alter table public.activity_logs enable row level security;
create policy "parents read log" on public.activity_logs
  for select to authenticated using (private.is_parent(family_id));
grant select on public.activity_logs to authenticated;

create function private.log_activity(
  p_family uuid, p_action text, p_module text, p_description text, p_record uuid default null, p_details jsonb default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- The family is already gone while a whole family is being deleted.
  if exists (select 1 from public.families where id = p_family) then
    insert into public.activity_logs (family_id, user_id, user_name, action, module, description, record_id, details)
    values (p_family, auth.uid(), private.my_name(p_family), p_action, p_module, p_description, p_record, p_details);
  end if;
end;
$$;

-- Ordinary tables. First argument: module. Second: what one record is
-- called. A third argument 'private' leaves the title out.
create function private.log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'updated_at' end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'updated_at' end;
  v_row jsonb := coalesce(v_new, v_old);
  v_label text := coalesce(v_row ->> 'title', v_row ->> 'display_name', v_row ->> 'name');
  v_action text := case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end;
begin
  if tg_op = 'UPDATE' and v_old = v_new then return null; end if;
  if tg_op = 'UPDATE' and (v_old ->> 'visibility') is distinct from (v_new ->> 'visibility') then
    v_action := 'permission_changed';
  elsif tg_op = 'INSERT' and tg_table_name in ('memories', 'documents') then
    v_action := 'uploaded';
  end if;
  if tg_table_name = 'memories' then v_label := coalesce(v_label, v_row ->> 'caption', 'untitled ' || (v_row ->> 'media_type')); end if;
  if tg_nargs > 2 then v_label := null; end if;
  perform private.log_activity((v_row ->> 'family_id')::uuid, v_action, tg_argv[0],
    initcap(replace(v_action, '_', ' ')) || ' ' || tg_argv[1] || coalesce(' "' || v_label || '"', '')
      || case when v_action = 'permission_changed' then ': now visible to ' || (v_new ->> 'visibility') else '' end,
    (v_row ->> 'id')::uuid);
  return null;
end;
$$;

do $$
declare r record;
begin
  for r in select * from (values
    ('personal_schedules', $a$'Personal schedule', 'an entry', 'private'$a$),
    ('family_events', $a$'Family schedule', 'event'$a$),
    ('repeating_tasks', $a$'Family schedule', 'repeating task'$a$),
    ('expense_categories', $a$'Petty cash', 'category'$a$),
    ('achievements', $a$'Achievements', 'achievement'$a$),
    ('announcements', $a$'Announcements', 'announcement'$a$),
    ('memories', $a$'Gallery', 'item'$a$),
    ('albums', $a$'Gallery', 'album'$a$),
    ('photo_categories', $a$'Gallery', 'category'$a$),
    ('documents', $a$'Documents', 'document'$a$),
    ('possessions', $a$'Possessions', 'possession'$a$),
    ('reminders', $a$'Reminders', 'a reminder', 'private'$a$),
    ('report_publications', $a$'Reports', 'published report'$a$)
  ) v(tbl, args) loop
    -- System bookkeeping on repeating tasks is not a person's action.
    execute format('create trigger log after insert or delete on public.%I for each row execute function private.log_change(%s)', r.tbl, r.args);
    execute format('create trigger log_update after update on public.%I for each row %s execute function private.log_change(%s)', r.tbl,
      case when r.tbl = 'repeating_tasks' then 'when ((old.title, old.weekday, old.assigned_to, old.category, old.instructions) is distinct from (new.title, new.weekday, new.assigned_to, new.category, new.instructions))' else '' end, r.args);
  end loop;
end;
$$;

-- Tasks: every status change comes from the task history.
create function private.log_task_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_task public.tasks; v_who text;
begin
  select * into v_task from public.tasks where id = new.task_id;
  select full_name into v_who from public.family_members where id = v_task.assigned_to;
  perform private.log_activity(new.family_id, new.action, 'Tasks',
    initcap(new.action) || ' task "' || v_task.title || '", assigned to ' || coalesce(v_who, 'Everyone')
      || coalesce('. ' || new.comment, ''), new.task_id);
  return null;
end;
$$;
create trigger log after insert on public.task_history for each row execute function private.log_task_history();

create function private.log_task_edit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.repeating_id is null then
      perform private.log_activity(old.family_id, 'deleted', 'Tasks', 'Deleted task "' || old.title || '"', old.id);
    end if;
  elsif (new.title, new.description, new.instructions, new.category, new.priority, new.planned_date, new.due_date)
     is distinct from (old.title, old.description, old.instructions, old.category, old.priority, old.planned_date, old.due_date) then
    perform private.log_activity(new.family_id, 'updated', 'Tasks', 'Updated task "' || new.title || '"', new.id);
  end if;
  return null;
end;
$$;
create trigger log after update or delete on public.tasks for each row execute function private.log_task_edit();

-- Money.
create function private.log_money() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_action text := case when new.reverses_id is not null then 'reversed' else new.type end;
begin
  perform private.log_activity(new.family_id, v_action, tg_argv[0],
    initcap(replace(v_action, '_', ' ')) || ' ' || to_char(new.amount, 'FM999,999,999,990.00') || ': ' || new.description,
    new.id, to_jsonb(new));
  return null;
end;
$$;
create trigger log after insert on public.petty_cash_transactions for each row execute function private.log_money('Petty cash');
create trigger log after insert on public.savings_transactions for each row execute function private.log_money('Savings');

-- People and permissions.
create function private.log_member() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_action text; v_text text;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'updated_at' end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'updated_at' end;
begin
  if tg_op = 'INSERT' then
    v_action := case when new.is_pending then 'registered' else 'created' end;
    v_text := case when new.is_pending then new.full_name || ' registered as a visitor and is waiting for a parent'
                   else 'Added ' || new.full_name || ' as ' || new.role end;
  elsif tg_op = 'DELETE' then
    v_action := 'deleted'; v_text := 'Removed ' || old.full_name;
  elsif new.role <> old.role then
    v_action := 'role_changed'; v_text := new.full_name || ': role changed from ' || old.role || ' to ' || new.role;
  elsif new.is_active <> old.is_active then
    v_action := 'permission_changed'; v_text := new.full_name || case when new.is_active then ' was given access' else ' was deactivated' end;
  elsif new.user_id is distinct from old.user_id then
    v_action := 'permission_changed'; v_text := new.full_name || case when new.user_id is null then ' lost their login' else ' now has a login' end;
  elsif v_old <> v_new then
    v_action := 'updated'; v_text := 'Updated ' || new.full_name;
  else
    return null;
  end if;
  perform private.log_activity((coalesce(v_new, v_old) ->> 'family_id')::uuid, v_action, 'Family members', v_text,
    (coalesce(v_new, v_old) ->> 'id')::uuid, jsonb_build_object('before', v_old, 'after', v_new));
  return null;
end;
$$;
create trigger log after insert or update or delete on public.family_members for each row execute function private.log_member();

create function private.log_other() returns trigger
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
  elsif tg_table_name = 'member_achievements' then
    if new.status = 'awarded' and (tg_op = 'INSERT' or old.status <> 'awarded') then
      perform private.log_activity(new.family_id, 'awarded', 'Achievements',
        'Awarded "' || (select title from public.achievements where id = new.achievement_id) || '" to '
        || coalesce((select full_name from public.family_members where id = new.member_id), 'the family'), new.id);
    end if;
  end if;
  return null;
end;
$$;
create trigger log after insert or update on public.invitations for each row execute function private.log_other();
create trigger log after update on public.families for each row execute function private.log_other();
create trigger log after insert or update on public.member_achievements for each row execute function private.log_other();

-- ---------- Login and logout ----------
-- Supabase stamps last_sign_in_at on every login, so logins are caught
-- on the server. Logouts are only known when someone presses the
-- button; closing the browser cannot be detected.

create function private.log_login() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity_logs (family_id, user_id, user_name, action, module, description)
  select family_id, user_id, full_name, 'login', 'Access', full_name || ' logged in'
  from public.family_members where user_id = new.id and is_active;
  return new;
exception when others then
  -- A logging problem must never stop someone from logging in.
  raise warning 'login not logged: %', sqlerrm;
  return new;
end;
$$;
create trigger on_auth_user_login after update of last_sign_in_at on auth.users
  for each row when (new.last_sign_in_at is distinct from old.last_sign_in_at)
  execute function private.log_login();

create function public.log_logout() returns void
language sql security definer set search_path = '' as $$
  insert into public.activity_logs (family_id, user_id, user_name, action, module, description)
  select family_id, user_id, full_name, 'logout', 'Access', full_name || ' logged out'
  from public.family_members where user_id = auth.uid() and is_active;
$$;
grant execute on function public.log_logout() to authenticated;
