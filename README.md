# Boncoeur Family

A private family management app: schedules, children's tasks, reminders, petty cash, savings, photos and videos, documents, possessions, achievements, announcements, reports and analytics, with separate access for parents, kids and visitors.

It is plain HTML, CSS and JavaScript with [Supabase](https://supabase.com) for the database, login and file storage. There is no build step.

## Who sees what

| Page | Parent | Kid | Visitor |
|---|---|---|---|
| Dashboard, Gallery, Announcements, Reports | All | Family content, published reports | Only what is shared with visitors |
| Family Schedule, Tasks, Reminders, Members, Achievements | Manage | View, and tick their own and "Everyone" tasks | No |
| Documents, Possessions | Manage | Only items marked for kids | No |
| My Schedule, Petty Cash, Savings, Analytics, Logs | Yes | No | No |

## Structure

```
*.html                 one file per page
css/style.css          all styles
js/config.js           which Supabase project to use
js/supabase.js         the shared Supabase client
js/utils.js            helpers: escaping, forms, dates, errors
js/auth.js, js/nav.js  session check and navigation
js/pdf-report.js       PDF reports and their page limits
js/ledger.js           shared by petty cash and savings
js/<page>.js           one script per page
supabase/migrations/   database schema, in order
supabase/functions/    child-login: logins for children without an email; accept-invite: accounts from invitation links
supabase/tests/        permission tests for every role
```

## Run it on your computer

You need Node.js and Docker Desktop (running).

```sh
npx supabase@3.8.0 start -x studio,imgproxy,logflare,vector,supavisor,postgres-meta
npx http-server . -a 127.0.0.1 -p 5500 -c-1
```

Then open http://127.0.0.1:5500, log in as `parent@example.com` with the password `password123`, and set up the family with the setup code `local-setup` (all of these exist only in the local copy). Emails sent by the local copy (confirmations, password resets) appear at http://127.0.0.1:54324.

| Command | What it does |
|---|---|
| `npx supabase@3.8.0 test db` | Runs the permission tests |
| `npx supabase@3.8.0 db reset` | Rebuilds the **local** database from the migrations, erasing its data |
| `npx supabase@3.8.0 stop` | Stops the local Supabase |

## Changing the database

Never edit a migration that has already been applied to production. Add a new one with `npx supabase@3.8.0 migration new <name>`, then run `db reset` and `test db`.

## How access is protected

- Row Level Security is on for every table and denies by default. The app's own role checks are only for convenience.
- A role is stored in `family_members`, which only parents can change. A family always keeps at least one active parent.
- The first parent needs a one-time setup code that only the owner of the database can create.
- Joining is by invitation only, and the database refuses any other new account. An invitation link works once, for one email, for 7 days, with the role the parent chose. No confirmation email is sent: having the link is the proof, so send it privately. Parents can also create a username login for a child.
- A parent can deactivate a member (access stops, everything is kept) or remove them for good (their login, tasks, achievements and reminders are deleted; money entries, photos and documents stay).
- Task completion is recorded by the database: who ticked it, when, and every later change.
- Petty cash and savings can't be edited or erased. A correction adds a reversal and a new entry. Balances are always calculated.
- Photos, videos and documents are in private storage and open through short-lived links.
- The activity log is written by the database, and only parents can read it.

## PDF limits

Petty cash and general reports have at most 3 pages, savings 25. When there is more, the oldest rows are left out of the PDF and a notice says how many. Nothing is deleted from the database.

## Going live

1. Create a **new** Supabase project, used only by this app.
2. Link it and apply the database and function:
   ```sh
   npx supabase@3.8.0 login
   npx supabase@3.8.0 link --project-ref <project-ref>
   npx supabase@3.8.0 db push
   npx supabase@3.8.0 functions deploy child-login accept-invite
   ```
3. In the Supabase dashboard, under Authentication: keep email confirmation **on**, set the minimum password length to 8, set the Site URL to your live address, and add `https://<your-domain>/**` to the redirect URLs.
4. Under Storage settings, check that the upload file size limit is at least 50 MB.
5. Set up your own SMTP provider there too. Supabase's built-in email is only meant for testing. Only "Forgot password" needs it.
6. Put the project URL and **publishable** key in `js/config.js`. Both are public by design. Never put a secret or `service_role` key in this repository.
7. In the SQL Editor, run `select private.new_setup_code();`. Create your own account under Authentication > Users > Add user, log in to the app and use the code to set up the family. It works once and expires after 7 days.
8. Publish the files as a static site. This app uses GitHub Pages: every push to `main` updates it.
