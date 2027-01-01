-- Atomic creator withdrawal lock + idempotent deposit reference index.
--
-- Prevents two concurrent withdrawal clicks from both reading the same
-- 'available' balance and triggering duplicate Paystack transfers, and lets
-- Paystack webhooks reconcile async transfer failures/reversals by reference.

alter table wallet_transactions
  add column if not exists paystack_transfer_reference text;

create index if not exists wallet_transactions_transfer_ref_idx
  on wallet_transactions (paystack_transfer_reference)
  where paystack_transfer_reference is not null;

-- Prevent duplicate deposit credits when both the browser callback and the
-- Paystack webhook fire for the same reference.
create unique index if not exists brand_wallet_transactions_paystack_ref_uniq
  on brand_wallet_transactions (paystack_reference)
  where paystack_reference is not null;

create or replace function claim_creator_withdrawal(
  p_creator_id uuid,
  p_min_cents integer,
  p_reference text
)
returns bigint
language plpgsql
set search_path = public
as $$
declare
  v_has_pending boolean;
  v_available bigint;
begin
  -- Serialize concurrent withdrawal attempts for this creator.
  perform id from creators where id = p_creator_id for update;

  select exists(
    select 1 from wallet_transactions
    where creator_id = p_creator_id and status = 'pending'
  ) into v_has_pending;

  if v_has_pending then
    raise exception 'withdrawal_pending';
  end if;

  select coalesce(sum(amount_cents), 0) into v_available
  from wallet_transactions
  where creator_id = p_creator_id and status = 'available';

  if v_available < p_min_cents then
    raise exception 'withdrawal_min_balance';
  end if;

  update wallet_transactions
  set status = 'pending',
      paystack_transfer_reference = p_reference
  where creator_id = p_creator_id
    and status = 'available';

  return v_available;
end;
$$;

notify pgrst, 'reload schema';
