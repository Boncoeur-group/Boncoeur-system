-- ============================================================
-- Boncoeur Family — Savings (parents only)
--
-- Completely separate from petty cash: its own account, ledger and
-- functions. The ledger is append-only. Clients have no INSERT,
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

create table public.savings_accounts (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  name text not null default 'Family savings' check (char_length(btrim(name)) between 1 and 80),
  currency text not null default 'RWF' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  unique (family_id, name),
  unique (id, family_id)
);

create table public.savings_transactions (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  account_id uuid not null,
  seq bigint generated always as identity,
  type text not null check (type in ('deposit', 'withdrawal')),
  amount numeric(14, 2) not null check (amount > 0),
  description text not null check (char_length(btrim(description)) between 1 and 300),
  transaction_date date not null,
  -- Set on a reversal: the entry it cancels out. Unique, so an entry
  -- can only ever be reversed once.
  reverses_id uuid unique references public.savings_transactions(id),
  entered_by uuid default auth.uid() references public.profiles(id) on delete set null,
  entered_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, family_id) references public.savings_accounts(id, family_id)
);
create index savings_family_date_idx on public.savings_transactions (family_id, transaction_date desc, seq desc);
create index savings_account_idx on public.savings_transactions (account_id, transaction_date, seq);

alter table public.savings_accounts enable row level security;
alter table public.savings_transactions enable row level security;

create policy "parents read accounts" on public.savings_accounts
  for select to authenticated using (private.is_parent(family_id));
create policy "parents read ledger" on public.savings_transactions
  for select to authenticated using (private.is_parent(family_id));
grant select on public.savings_accounts, public.savings_transactions to authenticated;

-- ---------- Balance ----------

create view public.savings_balances with (security_invoker = true) as
select a.id as account_id, a.family_id, a.name, a.currency,
  coalesce(sum(case t.type when 'deposit' then t.amount else -t.amount end), 0)::numeric(16, 2) as balance
from public.savings_accounts a
left join public.savings_transactions t on t.account_id = a.id
group by a.id;

-- The ledger with the balance after each entry. is_void marks an entry
-- that was reversed, and the reversal itself; together they add up to
-- nothing, so hiding them never changes a balance.
create view public.savings_ledger with (security_invoker = true) as
select t.id, t.family_id, t.account_id, t.seq, t.type, t.amount, t.description,
  t.transaction_date, t.reverses_id, t.entered_by, t.entered_by_name, t.created_at,
  (t.reverses_id is not null or r.id is not null) as is_void,
  sum(case when t.reverses_id is not null or r.id is not null then 0
           when t.type = 'deposit' then t.amount else -t.amount end)
    over (partition by t.account_id order by t.transaction_date, t.seq)::numeric(16, 2) as balance_after
from public.savings_transactions t
left join public.savings_transactions r on r.reverses_id = t.id;
grant select on public.savings_balances, public.savings_ledger to authenticated;

-- ---------- Internal steps ----------

create function private.lock_savings(p_account uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  select family_id into v_family from public.savings_accounts where id = p_account for update;
  perform private.require_parent(v_family);
  return v_family;
end;
$$;

-- Raising here undoes the whole call.
create function private.check_savings(p_account uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select sum(case type when 'deposit' then amount else -amount end)
      from public.savings_transactions where account_id = p_account) < 0 then
    raise exception 'There is not enough money in savings for this.' using errcode = '23514';
  end if;
end;
$$;

create function private.insert_savings(
  p_family uuid, p_account uuid, p_type text, p_amount numeric, p_description text, p_date date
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
  insert into public.savings_transactions (family_id, account_id, type, amount, description, transaction_date, entered_by_name)
  values (p_family, p_account, p_type, p_amount, btrim(p_description), p_date, private.my_name(p_family))
  returning id into v_id;
  return v_id;
end;
$$;

create function private.reverse_savings_row(p_original public.savings_transactions, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_original.reverses_id is not null then
    raise exception 'A reversal cannot itself be reversed.' using errcode = '22023';
  end if;
  if exists (select 1 from public.savings_transactions where reverses_id = p_original.id) then
    raise exception 'This transaction has already been reversed.' using errcode = '22023';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Please give a reason.' using errcode = '22023';
  end if;
  insert into public.savings_transactions
    (family_id, account_id, type, amount, description, transaction_date, reverses_id, entered_by_name)
  values (p_original.family_id, p_original.account_id,
    case p_original.type when 'deposit' then 'withdrawal' else 'deposit' end,
    p_original.amount, left('Reversal: ' || btrim(p_reason), 300), 
    p_original.transaction_date, p_original.id, private.my_name(p_original.family_id))
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------- What parents can call ----------

create function public.record_savings(
  p_account_id uuid, p_type text, p_amount numeric, p_description text, p_date date
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_family uuid := private.lock_savings(p_account_id);
  v_id uuid;
begin
  v_id := private.insert_savings(v_family, p_account_id, p_type, p_amount, p_description, p_date);
  perform private.check_savings(p_account_id);
  return v_id;
end;
$$;

create function public.reverse_savings(p_transaction_id uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_original public.savings_transactions;
  v_id uuid;
begin
  select * into v_original from public.savings_transactions where id = p_transaction_id;
  perform private.lock_savings(v_original.account_id);
  v_id := private.reverse_savings_row(v_original, p_reason);
  perform private.check_savings(v_original.account_id);
  return v_id;
end;
$$;

-- "Editing" = reverse the old entry and record the right one, together.
create function public.correct_savings(
  p_transaction_id uuid, p_type text, p_amount numeric, p_description text, p_date date,
  p_reason text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_original public.savings_transactions;
  v_family uuid;
  v_id uuid;
begin
  select * into v_original from public.savings_transactions where id = p_transaction_id;
  v_family := private.lock_savings(v_original.account_id);
  perform private.reverse_savings_row(v_original, p_reason);
  v_id := private.insert_savings(v_family, v_original.account_id, p_type, p_amount, p_description, p_date);
  perform private.check_savings(v_original.account_id);
  return v_id;
end;
$$;

grant execute on function
  public.record_savings(uuid, text, numeric, text, date),
  public.reverse_savings(uuid, text),
  public.correct_savings(uuid, text, numeric, text, date, text)
to authenticated;
