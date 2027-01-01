import "server-only";
import crypto from "node:crypto";
import type { Transaction } from "@libsql/client";
import { db } from "./db";

export class TransactionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "TransactionError";
    this.code = code;
  }
}

async function withWriteTransaction<T>(
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const tx = await db.transaction("write");
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (error) {
    try {
      await tx.rollback();
    } catch {
      // Ignore rollback errors so the original error is preserved.
    }
    throw error;
  } finally {
    tx.close();
  }
}

function asInt(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/**
 * Atomicity guarantee: runs inside a single libSQL BEGIN IMMEDIATE write
 * transaction (`db.transaction("write")`), which acquires SQLite's RESERVED
 * write lock upfront. Concurrent withdrawal attempts serialize instead of
 * reading the same `available` balance, and the pending-check, minimum-balance
 * guard, and `available -> pending` transition commit or roll back together.
 *
 * Mirrors `claim_creator_withdrawal` in database/add-atomic-withdrawal.sql.
 */
export async function claimCreatorWithdrawal(params: {
  creatorId: string;
  minCents: number;
  reference: string;
}): Promise<number> {
  return withWriteTransaction(async (tx) => {
    const pendingRes = await tx.execute({
      sql: "SELECT 1 FROM wallet_transactions WHERE creator_id = ? AND status = 'pending' LIMIT 1",
      args: [params.creatorId],
    });
    if (pendingRes.rows.length > 0) {
      throw new TransactionError("withdrawal_pending");
    }

    const availRes = await tx.execute({
      sql: "SELECT COALESCE(SUM(amount_cents), 0) AS available FROM wallet_transactions WHERE creator_id = ? AND status = 'available'",
      args: [params.creatorId],
    });
    const available = asInt(availRes.rows[0]?.available);

    if (available < params.minCents) {
      throw new TransactionError("withdrawal_min_balance");
    }

    await tx.execute({
      sql: "UPDATE wallet_transactions SET status = 'pending', paystack_transfer_reference = ? WHERE creator_id = ? AND status = 'available'",
      args: [params.reference, params.creatorId],
    });

    return available;
  });
}

/**
 * Atomicity guarantee: runs inside a single libSQL BEGIN IMMEDIATE write
 * transaction (`db.transaction("write")`). Concurrent approvals of a brand's
 * missions serialize on the write lock so two approvals cannot both read a
 * stale wallet balance and jointly overspend it; the balance check, funding
 * debit, and `draft -> live` status flip commit or roll back together.
 *
 * Mirrors `approve_mission` in database/add-transactional-approvals.sql.
 */
export async function approveMissionTransaction(missionId: string): Promise<void> {
  return withWriteTransaction(async (tx) => {
    const missionRes = await tx.execute({
      sql: "SELECT id, brand_id, status, reward_pool_cents FROM missions WHERE id = ?",
      args: [missionId],
    });
    const mission = missionRes.rows[0];
    if (!mission) {
      throw new TransactionError("mission_not_found");
    }

    const status = String(mission.status);
    if (status === "rejected") {
      throw new TransactionError("mission_rejected");
    }
    if (status !== "draft") {
      // Already approved/live — nothing to fund again.
      return;
    }

    const brandId = String(mission.brand_id);
    const rewardPoolCents = asInt(mission.reward_pool_cents);

    const balanceRes = await tx.execute({
      sql: "SELECT COALESCE(SUM(amount_cents), 0) AS balance_cents FROM brand_wallet_transactions WHERE brand_id = ? AND status = 'completed'",
      args: [brandId],
    });
    const balanceCents = asInt(balanceRes.rows[0]?.balance_cents);

    const fundedRes = await tx.execute({
      sql: "SELECT 1 FROM brand_wallet_transactions WHERE mission_id = ? AND type = 'campaign_funding' LIMIT 1",
      args: [missionId],
    });
    const alreadyFunded = fundedRes.rows.length > 0;

    if (!alreadyFunded && balanceCents < rewardPoolCents) {
      throw new TransactionError("insufficient_funds");
    }

    if (!alreadyFunded) {
      await tx.execute({
        sql: "INSERT INTO brand_wallet_transactions (id, brand_id, mission_id, amount_cents, type, status) VALUES (?, ?, ?, ?, 'campaign_funding', 'completed')",
        args: [crypto.randomUUID(), brandId, missionId, -rewardPoolCents],
      });
    }

    const nowIso = new Date().toISOString();
    await tx.execute({
      sql: "UPDATE missions SET status = 'live', approved_at = ?, funded_at = ? WHERE id = ?",
      args: [nowIso, nowIso, missionId],
    });
  });
}

/**
 * Atomicity guarantee: runs inside a single libSQL BEGIN IMMEDIATE write
 * transaction (`db.transaction("write")`). Serializes against concurrent
 * mission closes, approvals, and submission payouts so the unspent refund
 * calculation, `live -> closed` transition, and refund credit to the brand
 * wallet commit or roll back together.
 *
 * Mirrors `close_mission` in database/add-close-mission.sql.
 */
export async function closeMissionTransaction(missionId: string): Promise<void> {
  return withWriteTransaction(async (tx) => {
    const missionRes = await tx.execute({
      sql: "SELECT id, brand_id, status, reward_pool_cents FROM missions WHERE id = ?",
      args: [missionId],
    });
    const mission = missionRes.rows[0];
    if (!mission) {
      throw new TransactionError("mission_not_found");
    }
    if (String(mission.status) !== "live") {
      throw new TransactionError("mission_not_live");
    }

    const brandId = String(mission.brand_id);
    const rewardPoolCents = asInt(mission.reward_pool_cents);

    const earnedRes = await tx.execute({
      sql: `SELECT COALESCE(SUM(wt.amount_cents), 0) AS already_earned
            FROM wallet_transactions wt
            JOIN submissions s ON s.id = wt.submission_id
            WHERE s.mission_id = ?
              AND wt.status IN ('available', 'paid', 'pending')`,
      args: [missionId],
    });
    const alreadyEarned = asInt(earnedRes.rows[0]?.already_earned);
    const refund = Math.max(rewardPoolCents - alreadyEarned, 0);

    await tx.execute({
      sql: "UPDATE missions SET status = 'closed' WHERE id = ?",
      args: [missionId],
    });

    if (refund > 0) {
      await tx.execute({
        sql: "INSERT INTO brand_wallet_transactions (id, brand_id, mission_id, amount_cents, type, status) VALUES (?, ?, ?, ?, 'refund', 'completed')",
        args: [crypto.randomUUID(), brandId, missionId, refund],
      });
    }
  });
}

type PayoutTier = {
  min_views: number;
  payout_per_3_cents: number;
};

function parsePayoutTiers(raw: unknown): PayoutTier[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (t): t is PayoutTier =>
          t !== null &&
          typeof t === "object" &&
          typeof (t as PayoutTier).min_views === "number" &&
          typeof (t as PayoutTier).payout_per_3_cents === "number",
      )
      .sort((a, b) => b.min_views - a.min_views);
  } catch {
    return [];
  }
}

/**
 * Atomicity guarantee: runs inside a single libSQL BEGIN IMMEDIATE write
 * transaction (`db.transaction("write")`). Concurrent reviews of sibling
 * submissions serialize on the write lock so the submission status update,
 * audit review insert, per-3 tiered batch payout calculation, and pool-capped
 * wallet credit commit or roll back together without overspending the pool.
 *
 * Mirrors the latest `review_submission` in database/add-tiered-payout-review.sql
 * (per-3 batch payout with tiered view milestones).
 */
export async function reviewSubmissionTransaction(params: {
  submissionId: string;
  decision: string;
  reason: string;
  reviewerUserId: string;
}): Promise<void> {
  const nextStatus =
    params.decision === "approve"
      ? "approved"
      : params.decision === "request_fix"
        ? "needs_fix"
        : "rejected";

  return withWriteTransaction(async (tx) => {
    const subRes = await tx.execute({
      sql: "SELECT id, mission_id, creator_id FROM submissions WHERE id = ?",
      args: [params.submissionId],
    });
    const submission = subRes.rows[0];
    if (!submission) {
      throw new TransactionError("submission_not_found");
    }

    const missionId = String(submission.mission_id);
    const creatorId = String(submission.creator_id);

    const missionRes = await tx.execute({
      sql: "SELECT id, reward_pool_cents, payout_per_3_submissions_cents, payout_tiers FROM missions WHERE id = ?",
      args: [missionId],
    });
    const mission = missionRes.rows[0];
    const rewardPoolCents = asInt(mission?.reward_pool_cents);
    const payoutPer3Cents = asInt(mission?.payout_per_3_submissions_cents);
    const tiers = parsePayoutTiers(mission?.payout_tiers);

    await tx.execute({
      sql: "UPDATE submissions SET status = ?, reward_cents = 0 WHERE id = ?",
      args: [nextStatus, params.submissionId],
    });

    await tx.execute({
      sql: "INSERT INTO submission_reviews (id, submission_id, reviewer_user_id, decision, reason) VALUES (?, ?, ?, ?, ?)",
      args: [
        crypto.randomUUID(),
        params.submissionId,
        params.reviewerUserId,
        params.decision,
        params.reason,
      ],
    });

    if (nextStatus === "approved") {
      let owed = 0;

      if (tiers.length > 0) {
        const approvedRes = await tx.execute({
          sql: `SELECT s.id,
                       COALESCE((
                         SELECT m.views
                         FROM submission_metrics m
                         WHERE m.submission_id = s.id
                         ORDER BY m.captured_at DESC
                         LIMIT 1
                       ), 0) AS views
                FROM submissions s
                WHERE s.mission_id = ?
                  AND s.creator_id = ?
                  AND s.status = 'approved'
                ORDER BY s.submitted_at ASC, s.id ASC`,
          args: [missionId, creatorId],
        });

        const approvedRows = approvedRes.rows;
        const completeBatchCount = Math.floor(approvedRows.length / 3);
        for (let b = 0; b < completeBatchCount; b++) {
          const v0 = asInt(approvedRows[b * 3]?.views);
          const v1 = asInt(approvedRows[b * 3 + 1]?.views);
          const v2 = asInt(approvedRows[b * 3 + 2]?.views);
          const batchMinViews = Math.min(v0, v1, v2);

          // tiers is sorted descending by min_views, so the first match is the
          // highest qualifying tier for this batch of 3.
          const matchedTier = tiers.find((t) => t.min_views <= batchMinViews);
          owed += matchedTier ? matchedTier.payout_per_3_cents : payoutPer3Cents;
        }
      } else {
        const countRes = await tx.execute({
          sql: `SELECT COUNT(*) AS approved_count
                FROM submissions
                WHERE mission_id = ?
                  AND creator_id = ?
                  AND status = 'approved'`,
          args: [missionId, creatorId],
        });
        const approvedCount = asInt(countRes.rows[0]?.approved_count);
        owed = Math.floor(approvedCount / 3) * payoutPer3Cents;
      }

      const alreadyPaidRes = await tx.execute({
        sql: `SELECT COALESCE(SUM(wt.amount_cents), 0) AS already_paid
              FROM wallet_transactions wt
              JOIN submissions s ON s.id = wt.submission_id
              WHERE s.mission_id = ?
                AND s.creator_id = ?
                AND wt.status IN ('available', 'pending', 'paid')`,
        args: [missionId, creatorId],
      });
      const alreadyPaid = asInt(alreadyPaidRes.rows[0]?.already_paid);

      if (owed > alreadyPaid) {
        const missionPaidRes = await tx.execute({
          sql: `SELECT COALESCE(SUM(wt.amount_cents), 0) AS mission_paid
                FROM wallet_transactions wt
                JOIN submissions s ON s.id = wt.submission_id
                WHERE s.mission_id = ?
                  AND wt.status IN ('available', 'pending', 'paid')`,
          args: [missionId],
        });
        const missionPaid = asInt(missionPaidRes.rows[0]?.mission_paid);
        const poolRemaining = rewardPoolCents - missionPaid;
        const credit = Math.min(owed - alreadyPaid, poolRemaining);

        if (credit > 0) {
          await tx.execute({
            sql: "INSERT INTO wallet_transactions (id, creator_id, submission_id, amount_cents, status, label) VALUES (?, ?, ?, ?, 'available', 'Approved batch reward')",
            args: [crypto.randomUUID(), creatorId, params.submissionId, credit],
          });
        }
      }
    }
  });
}
