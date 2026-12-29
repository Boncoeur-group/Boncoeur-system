-- ==========================================================
-- Remove a family member for good (parents only)
--
-- Deactivating is the gentle option: access stops, everything is kept.
-- Removing deletes the person, their login, and what belongs only to
-- them: tasks, achievements, reminders and personal schedule. Shared
-- records stay and keep the person's name as text: money entries,
-- photos, documents, tasks they ticked for others, the activity log.
-- ==========================================================

-- Removing one person can delete hundreds of tasks. The log gets one
-- line, "Removed <name>", instead of a line for each of them.
create or replace function private.log_activity(
  p_family uuid, p_action text, p_module text, p_description text, p_record uuid default null, p_details jsonb default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('boncoeur.removing_member', true) = 'on' then return; end if;
  -- The family is already gone while a whole family is being deleted.
  if exists (select 1 from public.families where id = p_family) then
    insert into public.activity_logs (family_id, user_id, user_name, action, module, description, record_id, details)
    values (p_family, auth.uid(), private.my_name(p_family), p_action, p_module, p_description, p_record, p_details);
  end if;
end;
$$;

create function public.remove_member(p_member_id uuid) returns void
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
  delete from public.reminders where target_member_id = v_member.id;
  delete from public.personal_schedules where member_id = v_member.id;
  -- An event without participants means "everyone", so an event that was
  -- only for this person goes too.
  delete from public.family_events e
  where exists (select 1 from public.event_participants p where p.event_id = e.id and p.member_id = v_member.id)
    and not exists (select 1 from public.event_participants p where p.event_id = e.id and p.member_id <> v_member.id);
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
grant execute on function public.remove_member(uuid) to authenticated;

-- This is now the only way, so a login can never be left behind.
drop policy "parents delete members" on public.family_members;
revoke delete on public.family_members from authenticated;
