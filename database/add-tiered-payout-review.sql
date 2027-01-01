-- Tiered batch payout calculation inside review_submission.
--
-- Extends review_submission so campaigns with payout_tiers JSONB
-- ([{ "min_views": number, "payout_per_3_cents": number }, ...]) pay each
-- complete group of 3 approved submissions according to the highest tier
-- satisfied by all 3 videos in that group (based on submission_metrics.views),
-- falling back to payout_per_3_submissions_cents when no tiers or metrics exist.

drop function if exists review_submission(uuid, text, text, uuid);

create or replace function review_submission(
  p_submission_id uuid,
  p_decision text,
  p_reason text,
  p_reviewer_user_id uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_submission submissions%rowtype;
  v_mission missions%rowtype;
  v_next_status text;
  v_approved_count integer;
  v_owed bigint := 0;
  v_already_paid bigint;
  v_mission_paid bigint;
  v_pool_remaining bigint;
  v_credit bigint;
  v_has_tiers boolean;
begin
  v_next_status := case
    when p_decision = 'approve' then 'approved'
    when p_decision = 'request_fix' then 'needs_fix'
    else 'rejected'
  end;

  select * into v_submission from submissions where id = p_submission_id for update;
  if not found then
    raise exception 'submission_not_found';
  end if;

  select * into v_mission from missions where id = v_submission.mission_id for update;

  update submissions
  set status = v_next_status::submission_status,
      reward_cents = 0
  where id = p_submission_id;

  insert into submission_reviews (submission_id, reviewer_user_id, decision, reason)
  values (p_submission_id, p_reviewer_user_id, p_decision::review_decision, p_reason);

  if v_next_status = 'approved' then
    v_has_tiers := v_mission.payout_tiers is not null
      and jsonb_typeof(v_mission.payout_tiers) = 'array'
      and jsonb_array_length(v_mission.payout_tiers) > 0;

    if v_has_tiers then
      -- Group this creator's approved submissions into batches of 3 ordered by
      -- submitted_at, take the minimum verified view count in each complete
      -- batch, and award the highest tier whose min_views threshold it meets.
      with ranked as (
        select
          s.id,
          ((row_number() over (order by s.submitted_at, s.id) - 1) / 3) as batch_idx,
          coalesce((
            select m.views
            from submission_metrics m
            where m.submission_id = s.id
            order by m.captured_at desc
            limit 1
          ), 0) as views
        from submissions s
        where s.mission_id = v_submission.mission_id
          and s.creator_id = v_submission.creator_id
          and s.status = 'approved'
      ),
      complete_batches as (
        select batch_idx, min(views) as batch_min_views
        from ranked
        group by batch_idx
        having count(*) = 3
      ),
      batch_payouts as (
        select
          cb.batch_idx,
          coalesce(
            (
              select (t->>'payout_per_3_cents')::bigint
              from jsonb_array_elements(v_mission.payout_tiers) as t
              where (t->>'min_views')::integer <= cb.batch_min_views
              order by (t->>'min_views')::integer desc
              limit 1
            ),
            coalesce(v_mission.payout_per_3_submissions_cents, 0)::bigint
          ) as payout_cents
        from complete_batches cb
      )
      select coalesce(sum(payout_cents), 0) into v_owed from batch_payouts;
    else
      select count(*) into v_approved_count
      from submissions
      where mission_id = v_submission.mission_id
        and creator_id = v_submission.creator_id
        and status = 'approved';

      v_owed := (v_approved_count / 3)::bigint * coalesce(v_mission.payout_per_3_submissions_cents, 0);
    end if;

    select coalesce(sum(wt.amount_cents), 0) into v_already_paid
    from wallet_transactions wt
    join submissions s on s.id = wt.submission_id
    where s.mission_id = v_submission.mission_id
      and s.creator_id = v_submission.creator_id
      and wt.status in ('available', 'pending', 'paid');

    if v_owed > v_already_paid then
      select coalesce(sum(wt.amount_cents), 0) into v_mission_paid
      from wallet_transactions wt
      join submissions s on s.id = wt.submission_id
      where s.mission_id = v_mission.id
        and wt.status in ('available', 'pending', 'paid');

      v_pool_remaining := coalesce(v_mission.reward_pool_cents, 0) - v_mission_paid;
      v_credit := least(v_owed - v_already_paid, v_pool_remaining);

      if v_credit > 0 then
        insert into wallet_transactions (creator_id, submission_id, amount_cents, status, label)
        values (v_submission.creator_id, p_submission_id, v_credit, 'available', 'Approved batch reward');
      end if;
    end if;
  end if;
end;
$$;

notify pgrst, 'reload schema';
