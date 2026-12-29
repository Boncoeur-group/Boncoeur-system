-- ============================================================
-- Boncoeur Family — Petty cash (parents only)
--
-- The transactions table is append-only. Clients have no INSERT,
-- UPDATE or DELETE privilege on it; every change goes through the
-- functions below, which lock the account first so two parents
-- recording at once can never overspend it.
--
-- The balance is always the sum of the ledger. It is not stored, so
-- there is nothing that could be edited directly.
--
-- Fixing a mistake adds a reversal (dated like the original) and, when
-- correcting, a new entry. Nothing is ever removed.
-- ============================================================

create table public.petty_cash_accounts (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  name text not null default 'Family petty cash' check (char_length(btrim(name)) between 1 and 80),
  currency text not null default 'RWF' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  unique (family_id, name),
  unique (id, family_id)
);

create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (family_id, name),
  unique (id, family_id)
);

create table public.petty_cash_transactions (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  account_id uuid not null,
  seq bigint generated always as identity,
  type text not null check (type in ('cash_in', 'cash_out')),
  amount numeric(14, 2) not null check (amount > 0),
  description text not null check (char_length(btrim(description)) between 1 and 300),
  category_id uuid,
  transaction_date date not null,
  -- Set on a reversal: the entry it cancels out. Unique, so an entry
  -- can only ever be reversed once.
  reverses_id uuid unique references public.petty_cash_transactions(id),
  entered_by uuid default auth.uid() references public.profiles(id) on delete set null,
  entered_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, family_id) references public.petty_cash_accounts(id, family_id),
  foreign key (category_id, family_id) references public.expense_categories(id, family_id)
);
create index petty_cash_family_date_idx on public.petty_cash_transactions (family_id, transaction_date desc, seq desc);
create index petty_cash_account_idx on public.petty_cash_transactions (account_id, transaction_date, seq);
create index petty_cash_category_idx on public.petty_cash_transactions (category_id);

alter table public.petty_cash_accounts enable row level security;
alter table public.petty_cash_transactions enable row level security;
alter table public.expense_categories enable row level security;

create policy "parents read accounts" on public.petty_cash_accounts
  for select to authenticated using (private.is_parent(family_id));
create policy "parents read ledger" on public.petty_cash_transactions
  for select to authenticated using (private.is_parent(family_id));
grant select on public.petty_cash_accounts, public.petty_cash_transactions to authenticated;

create policy "parents read categories" on public.expense_categories
  for select to authenticated using (private.is_parent(family_id));
create policy "parents add categories" on public.expense_categories
  for insert to authenticated with check (private.is_parent(family_id));
create policy "parents rename categories" on public.expense_categories
  for update to authenticated using (private.is_parent(family_id)) with check (private.is_parent(family_id));
create policy "parents delete categories" on public.expense_categories
  for delete to authenticated using (private.is_parent(family_id));
grant select, insert (family_id, name), update (name), delete on public.expense_categories to authenticated;

-- ---------- Balance ----------

create view public.petty_cash_balances with (security_invoker = true) as
select a.id as account_id, a.family_id, a.name, a.currency,
  coalesce(sum(case t.type when 'cash_in' then t.amount else -t.amount end), 0)::numeric(16, 2) as balance
from public.petty_cash_accounts a
left join public.petty_cash_transactions t on t.account_id = a.id
group by a.id;

-- The ledger with the balance after each entry. is_void marks an entry
-- that was reversed, and the reversal itself; together they add up to
-- nothing, so hiding them never changes a balance.
create view public.petty_cash_ledger with (security_invoker = true) as
select t.id, t.family_id, t.account_id, t.seq, t.type, t.amount, t.description, t.category_id, c.name as category_name,
  t.transaction_date, t.reverses_id, t.entered_by, t.entered_by_name, t.created_at,
  (t.reverses_id is not null or r.id is not null) as is_void,
  sum(case when t.reverses_id is not null or r.id is not null then 0
           when t.type = 'cash_in' then t.amount else -t.amount end)
    over (partition by t.account_id order by t.transaction_date, t.seq)::numeric(16, 2) as balance_after
from public.petty_cash_transactions t
left join public.petty_cash_transactions r on r.reverses_id = t.id
left join public.expense_categories c on c.id = t.category_id;
grant select on public.petty_cash_balances, public.petty_cash_ledger to authenticated;

-- ---------- Internal steps ----------

create function private.lock_petty_cash(p_account uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  select family_id into v_family from public.petty_cash_accounts where id = p_account for update;
  perform private.require_parent(v_family);
  return v_family;
end;
$$;

-- Raising here undoes the whole call.
create function private.check_petty_cash(p_account uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select sum(case type when 'cash_in' then amount else -amount end)
      from public.petty_cash_transactions where account_id = p_account) < 0 then
    raise exception 'There is not enough money in petty cash for this.' using errcode = '23514';
  end if;
end;
$$;

create function private.insert_petty_cash(
  p_family uuid, p_account uuid, p_type text, p_amount numeric, p_description text, p_category uuid, p_date date
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter an amount above zero with at most two decimals.' using errcode = '22023';
  end if;
  if p_date is null or p_date > private.family_today(p_family) then
    raise exception 'The transaction date cannot be in the future.' using errcode = '22023';
  end if;
  insert into public.petty_cash_transactions (family_id, account_id, type, amount, description, category_id, transaction_date, entered_by_name)
  values (p_family, p_account, p_type, p_amount, btrim(p_description), p_category, p_date, private.my_name(p_family))
  returning id into v_id;
  return v_id;
end;
$$;

create function private.reverse_petty_cash_row(p_original public.petty_cash_transactions, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_original.reverses_id is not null then
    raise exception 'A reversal cannot itself be reversed.' using errcode = '22023';
  end if;
  if exists (select 1 from public.petty_cash_transactions where reverses_id = p_original.id) then
    raise exception 'This transaction has already been reversed.' using errcode = '22023';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Please give a reason.' using errcode = '22023';
  end if;
  insert into public.petty_cash_transactions
    (family_id, account_id, type, amount, description, category_id, transaction_date, reverses_id, entered_by_name)
  values (p_original.family_id, p_original.account_id,
    case p_original.type when 'cash_in' then 'cash_out' else 'cash_in' end,
    p_original.amount, left('Reversal: ' || btrim(p_reason), 300), p_original.category_id, 
    p_original.transaction_date, p_original.id, private.my_name(p_original.family_id))
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------- What parents can call ----------

create function public.record_petty_cash(
  p_account_id uuid, p_type text, p_amount numeric, p_description text, p_date date, p_category_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_family uuid := private.lock_petty_cash(p_account_id);
  v_id uuid;
begin
  v_id := private.insert_petty_cash(v_family, p_account_id, p_type, p_amount, p_description, p_category_id, p_date);
  perform private.check_petty_cash(p_account_id);
  return v_id;
end;
$$;

create function public.reverse_petty_cash(p_transaction_id uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_original public.petty_cash_transactions;
  v_id uuid;
begin
  select * into v_original from public.petty_cash_transactions where id = p_transaction_id;
  perform private.lock_petty_cash(v_original.account_id);
  v_id := private.reverse_petty_cash_row(v_original, p_reason);
  perform private.check_petty_cash(v_original.account_id);
  return v_id;
end;
$$;

-- "Editing" = reverse the old entry and record the right one, together.
create function public.correct_petty_cash(
  p_transaction_id uuid, p_type text, p_amount numeric, p_description text, p_date date,
  p_category_id uuid, p_reason text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_original public.petty_cash_transactions;
  v_family uuid;
  v_id uuid;
begin
  select * into v_original from public.petty_cash_transactions where id = p_transaction_id;
  v_family := private.lock_petty_cash(v_original.account_id);
  perform private.reverse_petty_cash_row(v_original, p_reason);
  v_id := private.insert_petty_cash(v_family, v_original.account_id, p_type, p_amount, p_description, p_category_id, p_date);
  perform private.check_petty_cash(v_original.account_id);
  return v_id;
end;
$$;

grant execute on function
  public.record_petty_cash(uuid, text, numeric, text, date, uuid),
  public.reverse_petty_cash(uuid, text),
  public.correct_petty_cash(uuid, text, numeric, text, date, uuid, text)
to authenticated;
