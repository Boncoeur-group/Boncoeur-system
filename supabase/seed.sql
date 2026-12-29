-- LOCAL TESTING ONLY. Runs with "db reset" on your computer and is not
-- part of what gets sent to the online project.
-- Setup code for the local copy: local-setup
insert into private.setup_codes (code_hash, expires_at)
values (private.hash_token('local-setup'), now() + interval '1 year');
