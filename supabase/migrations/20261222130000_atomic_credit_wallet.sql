-- Atomic AP Credits wallet operations.
--
-- Previously grant/spend were read-modify-write across separate statements:
-- concurrent spends could double-spend one balance, concurrent grants lost
-- updates, and a ledger insert followed by a failed wallet update left the
-- two permanently inconsistent (retries then reported alreadyApplied).
--
-- These RPCs do the whole operation in one transaction with the wallet row
-- locked, and verify idempotency keys are not replayed with a different
-- user/amount/type. Execute is service-role only.

create or replace function public.credit_grant(
  p_user_id uuid,
  p_amount integer,
  p_idempotency_key text,
  p_entry_type text default 'purchase',
  p_reference text default null,
  p_note text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance integer;
  v_existing public.credit_ledger%rowtype;
begin
  if p_user_id is null or p_amount is null or p_amount <= 0 then
    raise exception 'invalid_grant' using errcode = '22023';
  end if;

  insert into public.credit_wallets (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select balance into v_balance
  from public.credit_wallets
  where user_id = p_user_id
  for update;

  select * into v_existing
  from public.credit_ledger
  where idempotency_key = p_idempotency_key;

  if found then
    if v_existing.user_id <> p_user_id
       or v_existing.amount <> p_amount
       or v_existing.entry_type <> p_entry_type then
      raise exception 'idempotency_mismatch' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'ok', true, 'balance', v_balance, 'already_applied', true
    );
  end if;

  v_balance := v_balance + p_amount;

  insert into public.credit_ledger (
    user_id, amount, balance_after, entry_type, idempotency_key,
    reference, note, metadata
  ) values (
    p_user_id, p_amount, v_balance, p_entry_type, p_idempotency_key,
    p_reference, p_note, coalesce(p_metadata, '{}'::jsonb)
  );

  update public.credit_wallets
  set balance = v_balance,
      lifetime_purchased = lifetime_purchased + p_amount,
      updated_at = now()
  where user_id = p_user_id;

  return jsonb_build_object(
    'ok', true, 'balance', v_balance, 'already_applied', false
  );
end;
$$;

create or replace function public.credit_spend(
  p_user_id uuid,
  p_amount integer,
  p_idempotency_key text,
  p_entry_type text,
  p_reference text default null,
  p_project_id uuid default null,
  p_job_id text default null,
  p_note text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance integer;
  v_existing public.credit_ledger%rowtype;
begin
  if p_user_id is null or p_amount is null or p_amount <= 0 then
    raise exception 'invalid_spend' using errcode = '22023';
  end if;

  insert into public.credit_wallets (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select balance into v_balance
  from public.credit_wallets
  where user_id = p_user_id
  for update;

  select * into v_existing
  from public.credit_ledger
  where idempotency_key = p_idempotency_key;

  if found then
    if v_existing.user_id <> p_user_id
       or v_existing.amount <> -p_amount
       or v_existing.entry_type <> p_entry_type then
      raise exception 'idempotency_mismatch' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'ok', true, 'balance', v_balance, 'already_applied', true
    );
  end if;

  if v_balance < p_amount then
    return jsonb_build_object(
      'ok', false, 'error', 'insufficient_credits', 'balance', v_balance
    );
  end if;

  v_balance := v_balance - p_amount;

  insert into public.credit_ledger (
    user_id, amount, balance_after, entry_type, idempotency_key,
    reference, project_id, job_id, note, metadata
  ) values (
    p_user_id, -p_amount, v_balance, p_entry_type, p_idempotency_key,
    p_reference, p_project_id, p_job_id, p_note,
    coalesce(p_metadata, '{}'::jsonb)
  );

  update public.credit_wallets
  set balance = v_balance,
      lifetime_spent = lifetime_spent + p_amount,
      updated_at = now()
  where user_id = p_user_id;

  return jsonb_build_object(
    'ok', true, 'balance', v_balance, 'already_applied', false
  );
end;
$$;

revoke all on function public.credit_grant(uuid, integer, text, text, text, text, jsonb)
  from public, anon, authenticated;
revoke all on function public.credit_spend(uuid, integer, text, text, text, uuid, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.credit_grant(uuid, integer, text, text, text, text, jsonb)
  to service_role;
grant execute on function public.credit_spend(uuid, integer, text, text, text, uuid, text, text, jsonb)
  to service_role;
