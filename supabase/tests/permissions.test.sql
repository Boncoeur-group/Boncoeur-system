-- ============================================================
-- Boncoeur Family — Permission tests
--
-- Acts as each role directly against the database, with no app in
-- between. Run with:  npx supabase@3.8.0 test db
-- Everything is rolled back at the end.
-- ============================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- ---------- Helpers ----------
create schema t;
grant usage on schema t to authenticated, anon;
create table t.ids (key text primary key, id uuid);
grant select, insert, update on t.ids to authenticated, anon;

create function t.id(k text) returns uuid language sql stable as $$ select id from t.ids where key = k $$;
create function t.keep(k text, v uuid) returns void language sql as $$
  insert into t.ids values (k, v) on conflict (key) do update set id = excluded.id $$;
create function t.make_user(k text, p_confirmed boolean default true) returns void language plpgsql as $$
declare u uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, raw_user_meta_data)
  values (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', k || '@test.example',
          case when p_confirmed then now() end, jsonb_build_object('full_name', initcap(k), 'role', 'parent'));
  perform t.keep('u_' || k, u);
end $$;
-- Become a user, exactly as the API does it.
create function t.login(k text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', t.id('u_' || k), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
grant execute on all functions in schema t to authenticated, anon;

select t.make_user(k) from unnest(array['mum', 'dad', 'ann', 'ben', 'guest', 'stranger', 'otherkid', 'early']) k;

-- ---------- Every table is protected ----------
select is((select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity), 0, 'RLS is on for every public table');
select is((select count(*)::int from information_schema.role_table_grants
  where table_schema = 'public' and grantee = 'anon'), 0, 'logged-out users have no table access');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.prosecdef and not exists (
    select 1 from unnest(p.proconfig) c where c like 'search_path=%')), 0, 'every definer function pins search_path');
select results_eq($$ select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') $$,
  array['get_invitation'], 'logged-out users can only look up an invitation');

-- ---------- Setup and invitations ----------
create temp table tok (k text, v text);
grant all on tok to authenticated, anon;
insert into tok select 'setup', private.new_setup_code();
insert into tok select 'setup2', private.new_setup_code();
select t.login('stranger');
select throws_ok($$ select public.create_family('guess', 'Mine', 'S', 'father') $$, '42501', null, 'nobody becomes a parent without a setup code');
select throws_ok('select private.new_setup_code()', '42501', null, 'nor can they make a code');
select t.login('mum');
select lives_ok($$ select t.keep('fam', public.create_family((select v from tok where k = 'setup'), 'Boncoeur', 'Mum', 'mother')) $$, 'first parent creates the family with the code');
select throws_ok($$ select public.create_family((select v from tok where k = 'setup2'), 'Second', 'Mum', 'mother') $$, '23505', null, 'cannot create a second family');
select t.login('stranger');
select throws_ok($$ select public.create_family((select v from tok where k = 'setup'), 'Second', 'S', 'mother') $$, '42501', null, 'a setup code works once');

-- ---------- Accounts by invitation only ----------
reset role;
select throws_ok($$ select t.make_user('nobody', false); set constraints all immediate $$, '42501', null, 'nobody can register by themselves');
set constraints all deferred;
select t.login('mum');
select public.create_invitation(t.id('fam'), 'Newbie@test.example', 'kid', 'Newbie', 'other');
reset role;
select throws_ok($$ select t.make_user('newbie', false); set constraints all immediate $$, '42501', null, 'not even with an invited email address, without the link');
set constraints all deferred;
select lives_ok($$ select t.make_user('newbie'); set constraints all immediate $$, 'accounts made with admin rights work');
set constraints all deferred;
select is((select count(*)::int from public.family_members where user_id = t.id('u_newbie')), 0, 'an account alone gives no membership');
select t.login('newbie');
select is((select count(*)::int from families) + (select count(*)::int from family_members), 0, 'and sees nothing');
select t.login('mum');
select is((select role from family_members where user_id = t.id('u_mum')), 'parent', 'creator is a parent');

insert into tok select 'dad', public.create_invitation(t.id('fam'), 'DAD@test.example', 'parent', 'Dad', 'father');
insert into tok select 'ann', public.create_invitation(t.id('fam'), 'ann@test.example', 'kid', 'Ann', 'daughter');
insert into tok select 'ben', public.create_invitation(t.id('fam'), 'ben@test.example', 'kid', 'Ben', 'son');
insert into tok select 'guest', public.create_invitation(t.id('fam'), 'guest@test.example', 'visitor', 'Guest', 'friend');
insert into tok select 'unconfirmed', public.create_invitation(t.id('fam'), 'unconfirmed@test.example', 'kid', 'U', 'other');
insert into tok select 'revoked', public.create_invitation(t.id('fam'), 'stranger@test.example', 'kid', 'S', 'other');
select public.revoke_invitation((select id from invitations where email = 'stranger@test.example'));
select throws_ok('select token_hash from invitations', '42501', null, 'even parents cannot read token hashes');

select t.login('stranger');
select throws_ok($$ select public.accept_invitation((select v from tok where k = 'dad')) $$, '42501', null, 'invitation cannot be used by another email');
select throws_ok($$ select public.accept_invitation((select v from tok where k = 'revoked')) $$, '22023', null, 'revoked invitation is refused');
select throws_ok($$ select public.accept_invitation('guessed') $$, '22023', null, 'guessed token is refused');
select throws_ok($$ insert into family_members (family_id, role, full_name) values (t.id('fam'), 'parent', 'S') $$, '42501', null, 'stranger cannot add themselves');
select throws_ok($$ insert into family_members (family_id, role, full_name, user_id) values (t.id('fam'), 'parent', 'S', t.id('u_stranger')) $$, '42501', null, 'stranger cannot attach their login');
reset role;
select t.make_user('unconfirmed', false);
select t.login('unconfirmed');
select throws_ok($$ select public.accept_invitation((select v from tok where k = 'unconfirmed')) $$, '42501', null, 'unconfirmed email cannot join');

select t.login('dad');   select lives_ok($$ select public.accept_invitation((select v from tok where k = 'dad')) $$, 'dad joins');
select t.login('ann');   select lives_ok($$ select public.accept_invitation((select v from tok where k = 'ann')) $$, 'ann joins');
select t.login('ben');   select lives_ok($$ select public.accept_invitation((select v from tok where k = 'ben')) $$, 'ben joins');
select t.login('guest'); select lives_ok($$ select public.accept_invitation((select v from tok where k = 'guest')) $$, 'guest joins');
select throws_ok($$ select public.accept_invitation((select v from tok where k = 'guest')) $$, '22023', null, 'invitation is single-use');

reset role;
select t.keep('m_' || lower(full_name), id) from public.family_members where family_id = t.id('fam');
select t.keep('sav', id) from public.savings_accounts where family_id = t.id('fam');
select t.keep('acct', id) from public.petty_cash_accounts where family_id = t.id('fam');
select t.keep('pcat', id) from public.photo_categories where family_id = t.id('fam') and name = 'Birthdays';

-- A second, unrelated family.
select t.login('stranger');
select t.keep('fam2', public.create_family((select v from tok where k = 'setup2'), 'Others', 'Stranger', 'father'));
insert into family_members (family_id, role, full_name) values (t.id('fam2'), 'kid', 'Otherkid');
reset role;
select t.keep('m_otherkid', id) from public.family_members where full_name = 'Otherkid';

-- ---------- Parent creates content ----------
select t.login('mum');
insert into personal_schedules (family_id, member_id, title, schedule_date) values (t.id('fam'), t.id('m_mum'), 'Mum private', current_date);
insert into personal_schedules (family_id, member_id, title, schedule_date, is_shared) values (t.id('fam'), t.id('m_mum'), 'Mum shared', current_date, true);
insert into family_events (family_id, title, event_date) values (t.id('fam'), 'First event', current_date);
insert into family_events (family_id, title, event_date, is_important) values (t.id('fam'), 'Second event', current_date, true);
insert into tasks (family_id, assigned_to, title, instructions, planned_date, due_date) values
  (t.id('fam'), t.id('m_ann'), 'Ann chore', 'secret note', current_date, current_date),
  (t.id('fam'), t.id('m_ben'), 'Ben late', null, current_date - 5, current_date - 3),
  (t.id('fam'), t.id('m_ben'), 'Ben future', null, current_date + 5, current_date + 5),
  (t.id('fam'), null, 'Family shopping', null, current_date, current_date);
insert into announcements (family_id, title, body) values (t.id('fam'), 'Private news', 'x');
insert into announcements (family_id, title, body, visibility) values (t.id('fam'), 'Shared news', 'x', 'visitors');
insert into announcements (family_id, title, body, is_published) values (t.id('fam'), 'Draft', 'x', false);
insert into memories (family_id, category_id, title, storage_path, thumb_path) values
  (t.id('fam'), t.id('pcat'), 'Private photo', t.id('fam') || '/memories/p.jpg', t.id('fam') || '/memories/pt.jpg');
insert into memories (family_id, category_id, title, storage_path, thumb_path, visibility) values
  (t.id('fam'), t.id('pcat'), 'Shared photo', t.id('fam') || '/memories/s.jpg', t.id('fam') || '/memories/st.jpg', 'visitors');
select is((select visibility from memories where title = 'Private photo'), 'private', 'photos are private by default');
select lives_ok($$ insert into memories (family_id, category_id, media_type, storage_path) values (t.id('fam'), t.id('pcat'), 'video', t.id('fam') || '/memories/v.mp4') $$, 'a video needs no title or caption');
insert into documents (family_id, original_name, display_name, storage_path, mime_type, size_bytes) values (t.id('fam'), 'a.pdf', 'Secret deed', t.id('fam') || '/documents/a.pdf', 'application/pdf', 10);
insert into documents (family_id, original_name, display_name, storage_path, mime_type, size_bytes, visibility) values (t.id('fam'), 'b.pdf', 'School form', t.id('fam') || '/documents/b.pdf', 'application/pdf', 10, 'kids');
insert into possessions (family_id, name, estimated_value_usd) values (t.id('fam'), 'Private land', 9000);
insert into possessions (family_id, name, estimated_value_usd, visibility) values (t.id('fam'), 'Family car', 5000, 'kids');
insert into possession_photos (family_id, possession_id, storage_path) select family_id, id, family_id || '/possessions/' || case visibility when 'kids' then 'car.jpg' else 'land.jpg' end from possessions;
insert into reminders (family_id, target_member_id, title, remind_on) values
  (t.id('fam'), t.id('m_ann'), 'Ann reminder', current_date), (t.id('fam'), t.id('m_ben'), 'Ben reminder', current_date), (t.id('fam'), t.id('m_mum'), 'Mum reminder', current_date);
select is((select uploaded_by_name from documents where display_name = 'Secret deed'), 'Mum', 'the server records who uploaded a document');
select throws_ok($$ insert into tasks (family_id, assigned_to, title, planned_date, due_date) values (t.id('fam'), t.id('m_dad'), 'x', current_date, current_date) $$, '22023', null, 'tasks go to children only');
select throws_ok($$ insert into tasks (family_id, assigned_to, title, planned_date, due_date) values (t.id('fam'), t.id('m_otherkid'), 'x', current_date, current_date) $$, '22023', null, 'tasks cannot cross families');
select throws_ok($$ update tasks set status = 'completed' $$, '42501', null, 'status cannot be written directly');
select throws_ok($$ insert into memories (family_id, category_id, title, storage_path, thumb_path, uploaded_at) values (t.id('fam'), t.id('pcat'), 'x', 'a', 'b', now()) $$, '42501', null, 'upload time cannot be faked');
select throws_ok($$ insert into memories (family_id, category_id, title, storage_path, thumb_path) values (t.id('fam'), t.id('pcat'), 'x', t.id('fam2') || '/memories/x.jpg', t.id('fam') || '/memories/y.jpg') $$, '23514', null, 'a photo cannot point into another family folder');

reset role;
select t.keep('task_ann', id) from public.tasks where title = 'Ann chore';
select t.keep('task_late', id) from public.tasks where title = 'Ben late';
insert into storage.objects (bucket_id, name) select 'family-media', t.id('fam') || '/' || f from unnest(array['memories/p.jpg', 'memories/s.jpg', 'memories/st.jpg', 'members/ann.jpg', 'possessions/car.jpg', 'possessions/land.jpg']) f;
insert into storage.objects (bucket_id, name) select 'family-documents', t.id('fam') || '/documents/' || f from unnest(array['a.pdf', 'b.pdf']) f;

-- ---------- Other parent ----------
select t.login('dad');
select results_eq('select title from personal_schedules', array['Mum shared'], 'dad sees only what mum shared');
update personal_schedules set title = 'hacked';
delete from personal_schedules;
select is((select title from personal_schedules), 'Mum shared', 'dad cannot change or delete mum''s schedule');
select throws_ok($$ insert into personal_schedules (family_id, member_id, title, schedule_date) values (t.id('fam'), t.id('m_mum'), 'x', current_date) $$, '42501', null, 'dad cannot add to mum''s schedule');
select is((select count(*)::int from tasks), 4, 'dad sees all children''s tasks');
select is((select count(*)::int from reminders), 2, 'dad sees the children''s reminders but not mum''s own');
select is((select count(*)::int from activity_logs where description ilike '%mum private%' or description ilike '%mum reminder%'), 0, 'the log does not reveal mum''s private entries');

-- ---------- Petty cash ----------
select lives_ok($$ select t.keep('cash1', public.record_petty_cash(t.id('acct'), 'cash_in', 100000, 'Initial', current_date)) $$, 'dad records cash in');
select lives_ok($$ select t.keep('cash2', public.record_petty_cash(t.id('acct'), 'cash_out', 25000, 'Groceries', current_date)) $$, 'dad records an expense');
select is((select balance from petty_cash_balances), 75000.00, 'balance = in - out');
select throws_ok($$ select public.record_petty_cash(t.id('acct'), 'cash_out', 75000.01, 'Too much', current_date) $$, '23514', null, 'cannot overspend');
select throws_ok($$ select public.record_petty_cash(t.id('acct'), 'cash_in', -5, 'Negative', current_date) $$, '22023', null, 'negative amounts are refused');
select throws_ok($$ select public.reverse_petty_cash(t.id('cash1'), 'oops') $$, '23514', null, 'cannot reverse money already spent');
select lives_ok($$ select public.correct_petty_cash(t.id('cash2'), 'cash_out', 20000, 'Groceries', current_date, null, 'typo') $$, 'an expense can be corrected');
select is((select balance from petty_cash_balances), 80000.00, 'balance after correction');
select throws_ok($$ select public.reverse_petty_cash(t.id('cash2'), 'again') $$, '22023', null, 'an entry is reversed only once');
select is((select sum(amount) from petty_cash_ledger where type = 'cash_out' and not is_void), 20000.00, 'reversed pairs are left out of totals');
select is((select balance_after from petty_cash_ledger where not is_void order by transaction_date desc, seq desc limit 1), 80000.00, 'the running balance ends at the real balance');
select throws_ok($$ insert into petty_cash_transactions (family_id, account_id, type, amount, description, transaction_date) values (t.id('fam'), t.id('acct'), 'cash_in', 1, 'x', current_date) $$, '42501', null, 'parents cannot write the ledger directly');
select throws_ok('update petty_cash_transactions set amount = 1', '42501', null, 'the ledger cannot be edited');
select throws_ok('delete from petty_cash_transactions', '42501', null, 'the ledger cannot be deleted');
select is((select count(*)::int from activity_logs where module = 'Petty cash' and user_name = 'Dad'), 4, 'every entry is logged with who made it');
select throws_ok('delete from activity_logs', '42501', null, 'the log cannot be deleted');
select throws_ok($$ update activity_logs set description = 'x' $$, '42501', null, 'or edited');

-- ---------- Savings ----------
select lives_ok($$ select public.record_savings(t.id('sav'), 'deposit', 200000, 'Initial savings', current_date) $$, 'a parent records a deposit');
select lives_ok($$ select t.keep('sav2', public.record_savings(t.id('sav'), 'withdrawal', 50000, 'Emergency', current_date)) $$, 'and a withdrawal');
select throws_ok($$ select public.record_savings(t.id('sav'), 'withdrawal', 150001, 'Too much', current_date) $$, '23514', null, 'but not more than there is');
select is((select balance from savings_balances), 150000.00, 'savings balance');
select is((select balance from petty_cash_balances), 80000.00, 'petty cash is not affected by savings');
select lives_ok($$ select public.reverse_savings(t.id('sav2'), 'mistake') $$, 'a savings entry can be reversed');
select throws_ok('update savings_transactions set amount = 1', '42501', null, 'the savings ledger cannot be edited');

-- ---------- Kid ----------
select t.login('ann');
select is((select count(*)::int from personal_schedules), 0, 'kid sees no parent schedule');
select results_eq('select title from tasks order by seq', array['Ann chore', 'Family shopping'], 'kid reads only their own and everyone''s tasks');
select is((select count(*)::int from public.get_family_schedule(t.id('fam'), current_date - 10, current_date + 10) where item_type = 'task'), 4, 'family schedule shows every child''s tasks');
select results_eq($$ select title from public.get_family_schedule(t.id('fam'), current_date, current_date) $$, array['First event', 'Second event', 'Ann chore', 'Family shopping'], 'in the order they were created');
select is((select assigned_name from public.get_family_schedule(t.id('fam'), current_date - 10, current_date + 10) where title = 'Ben late'), 'Ben', 'with the child''s name');
select is((select status from public.get_family_schedule(t.id('fam'), current_date - 10, current_date + 10) where title = 'Ben late'), 'overdue', 'and works out overdue');
select throws_ok($$ select public.set_task_status(t.id('task_late'), 'completed') $$, '42501', null, 'kid cannot complete a sibling''s task');
select throws_ok($$ insert into tasks (family_id, assigned_to, title, planned_date, due_date) values (t.id('fam'), t.id('m_ben'), 'x', current_date, current_date) $$, '42501', null, 'kid cannot assign tasks');
select throws_ok($$ insert into family_events (family_id, title, event_date) values (t.id('fam'), 'x', current_date) $$, '42501', null, 'kid cannot add events');
update tasks set title = 'hacked'; update family_events set title = 'hacked'; delete from family_events; delete from tasks;
update family_members set role = 'parent'; update memories set visibility = 'visitors'; delete from memories;
update announcements set title = 'hacked';
select is((select count(*)::int from petty_cash_transactions) + (select count(*)::int from petty_cash_balances) + (select count(*)::int from petty_cash_ledger), 0, 'kid sees no petty cash');
select is((select count(*)::int from savings_accounts) + (select count(*)::int from savings_transactions) + (select count(*)::int from savings_balances) + (select count(*)::int from savings_ledger), 0, 'kid sees no savings');
select throws_ok($$ select public.record_savings(t.id('sav'), 'deposit', 1, 'x', current_date) $$, '42501', null, 'kid cannot record savings');
select results_eq('select display_name from documents', array['School form'], 'kid sees permitted documents only');
select results_eq('select name from possessions', array['Family car'], 'kid sees permitted possessions only');
select is((select count(*)::int from possession_photos), 1, 'and only their photos');
select results_eq('select title from reminders', array['Ann reminder'], 'kid sees only their own reminders');
select throws_ok($$ insert into reminders (family_id, target_member_id, title, remind_on) values (t.id('fam'), t.id('m_ben'), 'x', current_date) $$, '42501', null, 'kid cannot create reminders');
select throws_ok($$ insert into documents (family_id, original_name, display_name, storage_path, mime_type, size_bytes) values (t.id('fam'), 'k', 'k', t.id('fam') || '/documents/k.pdf', 'x', 1) $$, '42501', null, 'kid cannot add documents');
delete from documents; delete from possessions; update documents set visibility = 'kids';
select lives_ok($$ select public.set_reminder_status((select id from reminders), 'completed') $$, 'kid completes their own reminder');
select is((select count(*)::int from public.get_my_reminders(t.id('fam')) where title like 'Ben%' or title like 'Mum%'), 0, 'the reminder card shows nothing about others');
select throws_ok($$ select public.record_petty_cash(t.id('acct'), 'cash_in', 1, 'x', current_date) $$, '42501', null, 'kid cannot record petty cash');
select throws_ok($$ insert into member_achievements (family_id, achievement_id, member_id) select t.id('fam'), id, t.id('m_ann') from achievements limit 1 $$, '42501', null, 'kid cannot award themselves');
select throws_ok($$ insert into memories (family_id, category_id, title, storage_path, thumb_path) values (t.id('fam'), t.id('pcat'), 'x', t.id('fam') || '/memories/k.jpg', t.id('fam') || '/memories/kt.jpg') $$, '42501', null, 'kid cannot add photos');
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('family-media', t.id('fam') || '/memories/k.jpg') $$, '42501', null, 'kid cannot upload files');
select throws_ok($$ select public.create_invitation(t.id('fam'), 'a@b.co', 'parent', 'X') $$, '42501', null, 'kid cannot invite');
select throws_ok($$ select public.publish_report(t.id('fam'), 'activity', 'x', current_date, current_date, 'kids') $$, '42501', null, 'kid cannot publish reports');
select is((select count(*)::int from announcements), 2, 'kid sees published announcements, not drafts');
select is((select count(*)::int from family_members where role = 'visitor'), 0, 'kid does not see the visitor list');
select is((select count(*)::int from public.get_member_performance(t.id('fam'), current_date - 10, current_date + 10)), 1, 'kid sees only their own performance');
select is((select count(*)::int from invitations) + (select count(*)::int from activity_logs), 0, 'kid sees no invitations or activity log');
select lives_ok($$ select public.set_task_status(t.id('task_ann'), 'completed') $$, 'kid completes their own task');
select throws_ok($$ select public.verify_task(t.id('task_ann'), true) $$, '42501', null, 'kid cannot approve it');
select public.set_task_status((select id from tasks where title = 'Family shopping'), 'completed');
select t.login('ben');
select is((select completed_by_name from public.get_family_schedule(t.id('fam'), current_date, current_date) where title = 'Family shopping'), 'Ann', 'everyone sees who completed a shared task');
select throws_ok($$ select public.set_task_status((select id from tasks where title = 'Family shopping'), 'pending') $$, '42501', null, 'a sibling cannot undo it');
select is((select count(*)::int from task_history where task_id = t.id('task_ann')), 0, 'or read a sibling''s task history');

reset role;
select is((select count(*)::int from public.tasks where title = 'hacked') + (select count(*)::int from public.family_events where title = 'hacked')
  + (select count(*)::int from public.announcements where title = 'hacked'), 0, 'none of the kid''s edits went through');
select is((select count(*)::int from public.tasks where family_id = t.id('fam')), 4, 'no task was deleted');
select is((select count(*)::int from public.documents) + (select count(*)::int from public.possessions), 4, 'no document or possession was deleted');
select is((select count(*)::int from public.documents where visibility = 'kids'), 1, 'no document was opened up');
select is((select count(*)::int from public.family_events where family_id = t.id('fam')), 2, 'no event was deleted');
select is((select count(*)::int from public.memories where visibility = 'private'), 2, 'photo visibility did not change');
select is((select role from public.family_members where id = t.id('m_ann')), 'kid', 'kid did not become a parent');

-- ---------- Verification ----------
select t.login('mum');
select throws_ok($$ select public.verify_task(t.id('task_ann'), false, ' ') $$, '22023', null, 'rejecting needs a reason');
select lives_ok($$ select public.verify_task(t.id('task_ann'), false, 'Under the bed too') $$, 'parent rejects');
select results_eq($$ select status, verification_status, parent_comment from tasks where id = t.id('task_ann') $$,
  $$ values ('pending', 'rejected', 'Under the bed too') $$, 'the task goes back to pending with the reason');
select public.set_task_status(t.id('task_ann'), 'completed');
select is((select completed_by_name from tasks where id = t.id('task_ann')), 'Mum', 'a parent ticking for a child is recorded as the parent');
select lives_ok($$ select public.verify_task(t.id('task_ann'), true) $$, 'parent approves the second try');
select t.login('ann');
select throws_ok($$ select public.set_task_status(t.id('task_ann'), 'pending') $$, '22023', null, 'a child cannot undo an approved task');
select t.login('mum');
select public.set_task_status(t.id('task_ann'), 'pending');
select results_eq($$ select action, user_name from task_history where task_id = t.id('task_ann') order by id $$,
  $$ values ('created', 'Mum'), ('completed', 'Ann'), ('rejected', 'Mum'), ('completed', 'Mum'), ('approved', 'Mum'), ('reopened', 'Mum') $$, 'history keeps every step and who did it');
select throws_ok('delete from task_history', '42501', null, 'and cannot be erased');
delete from tasks where id = t.id('task_ann');
select is((select count(*)::int from tasks where id = t.id('task_ann')), 1, 'a task that was ever completed cannot be deleted');
select is((select count(*)::int from activity_logs where module = 'Tasks' and action = 'completed' and user_name = 'Ann'), 2, 'completions are in the activity log');
select results_eq($$ select total, completed, overdue, upcoming, completion_percent from public.get_member_performance(t.id('fam'), current_date - 10, current_date + 10) where member_id = t.id('m_ben') $$,
  $$ values (1::bigint, 0::bigint, 1::bigint, 1::bigint, 0::numeric) $$, 'future tasks do not lower the percentage');
select is((select days_overdue from task_overview where id = t.id('task_late')), (select ((now() at time zone 'Africa/Kigali')::date - due_date) from tasks where id = t.id('task_late')), 'days overdue');
update tasks set planned_date = current_date + 1, due_date = current_date + 1 where id = t.id('task_late');
select is((select original_date from tasks where id = t.id('task_late')), current_date - 5, 'moving a task keeps its original date');

select throws_ok($$ select public.publish_report(t.id('fam'), 'financial', 'Money', current_date, current_date, 'kids') $$, '23514', null, 'financial reports cannot be published');
select lives_ok($$ select public.publish_report(t.id('fam'), 'activity', 'Kids report', current_date, current_date, 'kids') $$, 'activity report is published to kids');
select lives_ok($$ select public.publish_report(t.id('fam'), 'family', 'Our month', current_date - 30, current_date, 'visitors') $$, 'family report is published to visitors');

select t.login('ann');
select is((select count(*)::int from storage.objects where bucket_id = 'family-media'), 5, 'kid can view family photos and permitted possessions');
select is((select count(*)::int from storage.objects where bucket_id = 'family-documents'), 1, 'and permitted document files');

-- ---------- Visitor ----------
select t.login('guest');
select is((select count(*)::int from family_events), 0, 'visitor sees no events');
select throws_ok($$ select * from public.get_family_schedule(t.id('fam'), current_date, current_date) $$, '42501', null, 'nor the family schedule');
select throws_ok($$ select * from public.get_my_reminders(t.id('fam')) $$, '42501', null, 'nor reminders');
select is((select count(*)::int from documents) + (select count(*)::int from possessions) + (select count(*)::int from possession_photos) + (select count(*)::int from savings_ledger) + (select count(*)::int from activity_logs) + (select count(*)::int from task_history) + (select count(*)::int from repeating_tasks) + (select count(*)::int from storage.objects where bucket_id = 'family-documents'), 0, 'nor documents, possessions, savings or logs');
select results_eq('select title from memories', array['Shared photo'], 'visitor sees shared photos only');
select is((select count(*)::int from storage.objects where bucket_id = 'family-media'), 2, 'visitor reaches only the shared photo''s files');
select is((select count(*)::int from storage.objects where name like '%/p.jpg'), 0, 'a private photo is unreachable even with its path');
select results_eq('select title from announcements', array['Shared news'], 'visitor sees shared announcements only');
select results_eq('select title from report_publications', array['Our month'], 'visitor sees visitor reports only');
select is((select snapshot ? 'important_events' from report_publications), false, 'without event names');
select is((select count(*)::int from tasks) + (select count(*)::int from personal_schedules) + (select count(*)::int from petty_cash_transactions)
  + (select count(*)::int from petty_cash_balances) + (select count(*)::int from member_achievements) + (select count(*)::int from event_participants), 0, 'visitor sees no private records');
select results_eq('select full_name from family_members', array['Guest'], 'visitor sees no family member details');
select throws_ok($$ select * from public.get_member_performance(t.id('fam'), current_date, current_date) $$, '42501', null, 'visitor cannot read performance');

-- ---------- Another family ----------
select t.login('stranger');
select is((select count(*)::int from families), 1, 'a parent sees only their own family');
select is((select count(*)::int from tasks) + (select count(*)::int from family_events) + (select count(*)::int from memories)
  + (select count(*)::int from announcements) + (select count(*)::int from petty_cash_transactions) + (select count(*)::int from report_publications)
  + (select count(*)::int from documents) + (select count(*)::int from possessions) + (select count(*)::int from savings_ledger) + (select count(*)::int from activity_logs where description like '%Mum%')
  + (select count(*)::int from storage.objects where bucket_id in ('family-media', 'family-documents')), 0, 'and nothing from another family');
select throws_ok($$ select * from public.get_family_schedule(t.id('fam'), current_date, current_date) $$, '42501', null, 'nor its schedule');
select throws_ok($$ select public.reverse_petty_cash(t.id('cash1'), 'x') $$, '42501', null, 'nor its petty cash');
select throws_ok($$ select public.verify_task(t.id('task_ann'), true) $$, '42501', null, 'nor its tasks');

-- ---------- Membership rules ----------
select t.login('mum');
update family_members set is_active = false where id = t.id('m_ann');
select t.login('ann');
select is((select count(*)::int from families) + (select count(*)::int from tasks) + (select count(*)::int from family_members), 0, 'a deactivated member loses all access');
select t.login('mum');
select lives_ok($$ update family_members set role = 'visitor' where id = t.id('m_dad') $$, 'one of two parents can be changed');
select throws_ok($$ update family_members set role = 'kid' where id = t.id('m_mum') $$, '23514', null, 'the last parent cannot be demoted');
select throws_ok($$ delete from family_members where id = t.id('m_mum') $$, '42501', null, 'members cannot be deleted directly');

-- ---------- Repeating tasks ----------
select t.keep('rep', public.save_repeating_task(t.id('fam'), null, 'Take out rubbish', extract(dow from (now() at time zone 'Africa/Kigali'))::int, t.id('m_ben'), 'chore', null));
select is((select count(*)::int from tasks where repeating_id = t.id('rep')), 3, 'a weekly task creates today and the next two weeks');
select public.ensure_repeating_tasks(t.id('fam'));
select is((select count(*)::int from tasks where repeating_id = t.id('rep')), 3, 'opening the schedule again creates no duplicates');
select public.save_repeating_task(t.id('fam'), t.id('rep'), 'Rubbish and recycling', extract(dow from (now() at time zone 'Africa/Kigali'))::int, t.id('m_ben'), 'chore', null);
select is((select count(*)::int from tasks where title = 'Rubbish and recycling'), 2, 'changing it updates future weeks and keeps today');
select t.login('ben');
select throws_ok($$ select public.save_repeating_task(t.id('fam'), null, 'x', 1, null, 'chore', null) $$, '42501', null, 'kid cannot create repeating tasks');
select throws_ok($$ select public.delete_repeating_task(t.id('rep')) $$, '42501', null, 'or delete them');
select t.login('mum');
select public.delete_repeating_task(t.id('rep'));
select is((select count(*)::int from tasks where title in ('Take out rubbish', 'Rubbish and recycling')), 1, 'deleting it removes future weeks only');

-- ---------- Login log ----------
reset role;
update auth.users set last_sign_in_at = now() where id = t.id('u_ben');
select is((select count(*)::int from public.activity_logs where action = 'login' and user_name = 'Ben'), 1, 'logins are logged by the server');
select t.login('mum');

-- ---------- Suggestions ----------
insert into tasks (family_id, assigned_to, title, planned_date, due_date)
  values (t.id('fam'), t.id('m_ben'), 'Last week', date_trunc('week', now() at time zone 'Africa/Kigali')::date - 7, current_date);
select public.set_task_status((select id from tasks where title = 'Last week'), 'completed');
select is(public.suggest_achievements(t.id('fam')) , 0, 'nothing is suggested before approval');
select public.verify_task((select id from tasks where title = 'Last week'), true);
-- "Ben late" may also fall in last week; cancel it so the week is complete.
select public.set_task_cancelled(t.id('task_late'), true);
select is(public.suggest_achievements(t.id('fam')), 1, 'a full week is suggested');
select is(public.suggest_achievements(t.id('fam')), 0, 'only once');
select t.login('ben');
select is((select count(*)::int from member_achievements), 0, 'the child does not see a suggestion');
select t.login('mum');
update member_achievements set status = 'awarded' where status = 'suggested';
select t.login('ben');
select is((select count(*)::int from member_achievements), 1, 'until a parent awards it');

-- ---------- Removing a member ----------
reset role;
select t.keep('r_ben', (select id from public.family_members where user_id = t.id('u_ben')));
select t.keep('r_mum', (select id from public.family_members where user_id = t.id('u_mum')));
insert into public.family_events (id, family_id, title, event_date) values ('00000000-0000-0000-0000-0000000000e1', t.id('fam'), 'Only Ben', current_date), ('00000000-0000-0000-0000-0000000000e2', t.id('fam'), 'Ben and Mum', current_date);
insert into public.event_participants (event_id, member_id, family_id) values ('00000000-0000-0000-0000-0000000000e1', t.id('r_ben'), t.id('fam')), ('00000000-0000-0000-0000-0000000000e2', t.id('r_ben'), t.id('fam')), ('00000000-0000-0000-0000-0000000000e2', t.id('r_mum'), t.id('fam'));
create temp table before_removal as select (select count(*) from public.petty_cash_transactions) + (select count(*) from public.savings_transactions) money, (select count(*) from public.activity_logs) logs, (select count(*) from public.tasks where assigned_to = t.id('r_ben')) tasks;
grant select on before_removal to authenticated;
select ok((select tasks > 0 from before_removal), 'the child has tasks');
select t.login('ann');
select throws_ok($$ select public.remove_member(t.id('r_ben')) $$, '42501', null, 'a kid cannot remove anyone');
select t.login('stranger');
select throws_ok($$ select public.remove_member(t.id('r_ben')) $$, '42501', null, 'nor can a stranger');
select t.login('mum');
select throws_ok($$ select public.remove_member(t.id('r_mum')) $$, '22023', null, 'a parent cannot remove themselves');
select lives_ok($$ select public.remove_member(t.id('r_ben')) $$, 'a parent removes a child who has tasks');
reset role;
select is((select count(*)::int from auth.users where id = t.id('u_ben')), 0, 'their login is gone');
select is((select count(*)::int from public.tasks where assigned_to = t.id('r_ben')) + (select count(*)::int from public.family_members where id = t.id('r_ben')), 0, 'and their tasks');
select results_eq($$ select title from public.family_events where title in ('Only Ben', 'Ben and Mum') $$, array['Ben and Mum'], 'only events of their own are deleted');
select is((select count(*) from public.petty_cash_transactions) + (select count(*) from public.savings_transactions), (select money from before_removal), 'no money entry is touched');
select is((select count(*) from public.activity_logs) - (select logs from before_removal), 1::bigint, 'the log gets one line');
select ok((select description like 'Removed %' and user_id = t.id('u_mum') from public.activity_logs order by id desc limit 1), 'which says who was removed, and by whom');
select t.login('ben');
select is((select count(*)::int from families) + (select count(*)::int from family_members), 0, 'an open session of theirs sees nothing');

-- ---------- Whole-family deletion (database owner only) ----------
reset role;
select lives_ok($$ delete from public.families where id = t.id('fam2') $$, 'an unused family can be removed cleanly');

select * from finish();
rollback;
