-- LOCAL TESTING ONLY. Runs with "db reset" on your computer and is not
-- part of what gets sent to the online project.
-- Setup code for the local copy: local-setup
insert into private.setup_codes (code_hash, expires_at)
values (private.hash_token('local-setup'), now() + interval '1 year');

-- First parent account for the local copy: parent@example.com, password123
with u as (
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, recovery_token, email_change, email_change_token_new)
  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'parent@example.com',
    extensions.crypt('password123', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Local Parent"}',
    now(), now(), '', '', '', '')
  returning id, email
)
insert into auth.identities (user_id, provider_id, provider, identity_data, created_at, updated_at)
select id, id::text, 'email', jsonb_build_object('sub', id, 'email', email, 'email_verified', true), now(), now() from u;
