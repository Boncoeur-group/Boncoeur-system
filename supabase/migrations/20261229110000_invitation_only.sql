-- ==========================================================
-- Invitation only
--
-- People can no longer register by themselves. A new account is
-- accepted only when a parent has an open invitation for that email, or
-- when it was made with admin rights (the child-login function, or
-- "Add user" in the Supabase dashboard).
-- ==========================================================

-- Self-registration used to put people in a waiting list.
drop trigger on_auth_user_confirmed on auth.users;
drop function private.on_user_confirmed();
drop function public.request_access();
drop function private.register_visitor(uuid);

-- Checked at the end of the transaction, because accounts made with
-- admin rights are inserted first and marked as confirmed just after.
-- Someone registering through the public API is never confirmed yet.
create function private.require_invitation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users where id = new.id and email_confirmed_at is null)
    and not exists (
      select 1 from public.invitations
      where email = lower(new.email) and accepted_at is null and revoked_at is null and expires_at > now()
    ) then
    raise exception 'Joining is by invitation only. Ask a parent for an invitation.' using errcode = '42501';
  end if;
  return null;
end;
$$;
revoke all on function private.require_invitation() from public;

create constraint trigger require_invitation after insert on auth.users
  deferrable initially deferred
  for each row execute function private.require_invitation();
