import { cache } from "react";
import type { Row } from "@libsql/client";
import {
  missions,
  scoreRules,
  stats,
  submissions,
  walletTransactions,
  getMission,
  getMissionTitle,
} from "./data";
import { db } from "./db";

function asStr(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return fallback;
  return String(value);
}

function asNullableStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : String(value);
}

function asNum(value: unknown, fallback = 0): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function asNullableNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asBool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "bigint") return value !== BigInt(0);
  if (typeof value === "string") return value !== "" && value !== "0" && value.toLowerCase() !== "false";
  return false;
}

function parseJsonArray<T>(value: unknown): T[] | null {
  if (Array.isArray(value)) return value as T[];
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as T[]) : null;
  } catch {
    return null;
  }
}

function placeholders(count: number): string {
  return Array(count).fill("?").join(", ");
}

// One creator lookup per request, shared across every creator-scoped query.
// A creator page (e.g. profile) calls several repository functions that each
// used to look the creator up by user_id separately — that's N DB round-trips
// for the same row. cache() collapses them into one. Selects the superset of
// columns those callers need.
const getCreatorRecord = cache(async (userId: string) => {
  const res = await db.execute({
    sql: `SELECT id, display_name, tiktok_handle, tiktok_username, tiktok_avatar_url,
                 tiktok_verified_at, spotify_display_name, spotify_connected_at
          FROM creators
          WHERE user_id = ?
          ORDER BY created_at ASC
          LIMIT 1`,
    args: [userId],
  });
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: asStr(row.id),
    display_name: asStr(row.display_name),
    tiktok_handle: asStr(row.tiktok_handle),
    tiktok_username: asNullableStr(row.tiktok_username),
    tiktok_avatar_url: asNullableStr(row.tiktok_avatar_url),
    tiktok_verified_at: asNullableStr(row.tiktok_verified_at),
    spotify_display_name: asNullableStr(row.spotify_display_name),
    spotify_connected_at: asNullableStr(row.spotify_connected_at),
  };
});

type MissionStatusRaw = "draft" | "live" | "closed" | "rejected";
type SubmissionStatusRaw = "submitted" | "in_review" | "approved" | "needs_fix" | "rejected";
type WalletStatusRaw = "pending" | "available" | "paid" | "reversed";

type PayoutTierRow = { min_views: number; payout_per_3_cents: number };

function formatMoney(cents: number) {
  return `₦${Math.round(cents / 100).toLocaleString()}`;
}

function parseMoney(label: string) {
  const amount = Number(label.replace(/[^0-9.]/g, ""));
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
}

function formatViews(views: number) {
  if (views >= 1000) return `${(views / 1000).toFixed(1)}k`;
  return views.toLocaleString();
}

function missionStatus(status: MissionStatusRaw) {
  if (status === "live") return "Live" as const;
  if (status === "closed") return "Closed" as const;
  if (status === "rejected") return "Rejected" as const;
  return "Draft" as const;
}

function submissionStatus(status: SubmissionStatusRaw) {
  if (status === "approved") return "Approved" as const;
  if (status === "needs_fix") return "Needs fix" as const;
  if (status === "rejected") return "Rejected" as const;
  return "Pending" as const;
}

const MISSION_SELECT = `
  SELECT m.*, b.name AS brand_name
  FROM missions m
  LEFT JOIN brands b ON b.id = m.brand_id
`;

function mapMission(row: Row) {
  const deadlineRaw = asStr(row.deadline);
  const deadline = new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
  }).format(new Date(deadlineRaw));

  const rawTiers = parseJsonArray<PayoutTierRow>(row.payout_tiers);
  const rawRules = parseJsonArray<string>(row.rules);
  const payoutPer3Cents = asNum(row.payout_per_3_submissions_cents, 0);
  const minimumViewsNum = asNum(row.minimum_views, 0);
  const viewsPerSubNum = asNullableNum(row.views_per_submission);
  const minVideoSeconds = asNum(row.minimum_video_seconds, 0);
  const disclosureRequired = asBool(row.disclosure_required);

  // Build payout tiers — prefer the JSON column, fall back to single fields.
  const payoutTiers: { minViews: number; payout: string }[] =
    rawTiers?.length
      ? rawTiers
          .slice()
          .sort((a, b) => a.min_views - b.min_views)
          .map((t) => ({ minViews: t.min_views, payout: formatMoney(t.payout_per_3_cents) }))
      : [{ minViews: viewsPerSubNum ?? minimumViewsNum, payout: formatMoney(payoutPer3Cents) }];

  const firstTier = payoutTiers[0];
  const lastTier = payoutTiers[payoutTiers.length - 1];
  const payoutRange =
    payoutTiers.length > 1
      ? `${firstTier.payout} – ${lastTier.payout}`
      : firstTier.payout;

  const requiredHashtag = asStr(row.required_hashtag);
  const requiredSoundRaw = asNullableStr(row.required_sound);

  return {
    id: asStr(row.id),
    brand: asNullableStr(row.brand_name) ?? "Brand",
    title: asStr(row.title),
    brief: asStr(row.brief),
    rewardPool: formatMoney(asNum(row.reward_pool_cents, 0)),
    payoutPerThreeSubmissions: payoutRange,
    payoutTiers,
    deadline,
    status: missionStatus(asStr(row.status, "draft") as MissionStatusRaw),
    minimumViews: firstTier.minViews.toLocaleString(),
    viewsPerSubmission: firstTier.minViews.toLocaleString(),
    requiredHashtag,
    requiredSound: requiredSoundRaw ?? "Creator choice",
    minFollowerCount: asNullableNum(row.minimum_follower_count),
    minVideoSeconds,
    spotifyTrackUrl: asNullableStr(row.spotify_track_url),
    spotifyTrackId: asNullableStr(row.spotify_track_id),
    spotifyTrackName: asNullableStr(row.spotify_track_name),
    spotifyArtistId: asNullableStr(row.spotify_artist_id),
    spotifyArtistName: asNullableStr(row.spotify_artist_name),
    fundingStatus: row.funded_at ? ("Funded" as const) : ("Pending deposit" as const),
    depositReference: asNullableStr(row.deposit_reference),
    approvedAt: asNullableStr(row.approved_at),
    rejectionReason: asNullableStr(row.rejection_reason),
    requirements: rawRules?.length
      ? rawRules
      : [
          `Use ${requiredHashtag}`,
          requiredSoundRaw ? `Use ${requiredSoundRaw}` : "Creator choice sound",
          `${firstTier.minViews.toLocaleString()} views required for each submission`,
          ...(minVideoSeconds > 0
            ? [`Video at least ${minVideoSeconds}s long`]
            : []),
          `${formatMoney(payoutPer3Cents)} paid per 3 approved submissions`,
          disclosureRequired ? "Add paid partnership disclosure" : "Disclosure optional",
        ],
  };
}

const SUBMISSION_SELECT = `
  SELECT
    s.id,
    s.mission_id,
    s.creator_id,
    s.tiktok_url,
    s.status,
    s.hashtag_ok,
    s.sound_ok,
    s.disclosure_ok,
    s.deadline_ok,
    s.public_video_ok,
    s.reward_cents,
    c.display_name AS creator_display_name,
    c.tiktok_handle AS creator_tiktok_handle,
    m.title AS mission_title,
    b.name AS mission_brand_name,
    sm.views AS metric_views,
    sm.likes AS metric_likes,
    sm.comments AS metric_comments,
    sm.shares AS metric_shares,
    sm.saves AS metric_saves,
    sc.composite AS score_composite
  FROM submissions s
  LEFT JOIN creators c ON c.id = s.creator_id
  LEFT JOIN missions m ON m.id = s.mission_id
  LEFT JOIN brands b ON b.id = m.brand_id
  LEFT JOIN submission_metrics sm
    ON sm.id = (
      SELECT sm2.id
      FROM submission_metrics sm2
      WHERE sm2.submission_id = s.id
      ORDER BY sm2.captured_at DESC
      LIMIT 1
    )
  LEFT JOIN submission_scores sc
    ON sc.id = (
      SELECT sc2.id
      FROM submission_scores sc2
      WHERE sc2.submission_id = s.id
      ORDER BY sc2.created_at DESC
      LIMIT 1
    )
`;

function mapSubmission(row: Row) {
  const hasMetrics = row.metric_views !== null && row.metric_views !== undefined;
  const viewsNum = asNum(row.metric_views, 0);
  const likesNum = asNum(row.metric_likes, 0);
  const commentsNum = asNum(row.metric_comments, 0);
  const sharesNum = asNum(row.metric_shares, 0);
  const savesNum = asNum(row.metric_saves, 0);

  const engagement =
    hasMetrics && viewsNum > 0
      ? `${(((likesNum + commentsNum + sharesNum + savesNum) / viewsNum) * 100).toFixed(1)}%`
      : "0.0%";

  return {
    id: asStr(row.id),
    creatorId: asStr(row.creator_id),
    creator: asNullableStr(row.creator_display_name) ?? "Creator",
    handle: asNullableStr(row.creator_tiktok_handle) ?? "@creator",
    missionId: asStr(row.mission_id),
    missionTitle: asNullableStr(row.mission_title) ?? "Campaign",
    missionBrand: asNullableStr(row.mission_brand_name) ?? "Brand",
    link: asStr(row.tiktok_url),
    views: hasMetrics ? formatViews(viewsNum) : "Pending",
    engagement,
    score: asNum(row.score_composite, 0),
    reward: formatMoney(asNum(row.reward_cents, 0)),
    status: submissionStatus(asStr(row.status, "submitted") as SubmissionStatusRaw),
    checks: {
      hashtag: asBool(row.hashtag_ok),
      sound: asBool(row.sound_ok),
      disclosure: asBool(row.disclosure_ok),
      deadline: asBool(row.deadline_ok),
    },
  };
}

function mapWalletTransaction(row: Row) {
  const status = asStr(row.status, "pending") as WalletStatusRaw;
  const amountCents = asNum(row.amount_cents, 0);
  return {
    id: asStr(row.id),
    label: asStr(row.label),
    amount: formatMoney(amountCents),
    amountCents,
    status: status.charAt(0).toUpperCase() + status.slice(1),
  };
}

async function tryDb<T>(query: () => Promise<T>) {
  try {
    return await query();
  } catch {
    return null;
  }
}

export async function listDashboardStats() {
  return stats;
}

export async function listMissions(ownerUserId?: string) {
  const rows = await tryDb(async () => {
    if (ownerUserId) {
      const brandRes = await db.execute({
        sql: "SELECT id FROM brands WHERE owner_user_id = ?",
        args: [ownerUserId],
      });
      const brandIds = brandRes.rows.map((row) => asStr(row.id));
      if (brandIds.length === 0) return [] as Row[];

      const res = await db.execute({
        sql: `${MISSION_SELECT} WHERE m.brand_id IN (${placeholders(brandIds.length)}) ORDER BY m.created_at DESC`,
        args: brandIds,
      });
      return res.rows;
    }

    const res = await db.execute({
      sql: `${MISSION_SELECT} ORDER BY m.created_at DESC`,
      args: [],
    });
    return res.rows;
  });

  if (rows === null) return ownerUserId ? [] : missions;
  return rows.map(mapMission);
}

export async function listBrandWalletTransactions(ownerUserId: string) {
  const rows = await tryDb(async () => {
    const brandRes = await db.execute({
      sql: "SELECT id FROM brands WHERE owner_user_id = ? ORDER BY created_at ASC LIMIT 1",
      args: [ownerUserId],
    });
    const brand = brandRes.rows[0];
    if (!brand) return [] as Row[];

    const res = await db.execute({
      sql: `SELECT id, amount_cents, type, status, label, created_at
            FROM brand_wallet_transactions
            WHERE brand_id = ?
            ORDER BY created_at DESC
            LIMIT 50`,
      args: [asStr(brand.id)],
    });
    return res.rows;
  });

  return (rows ?? []).map((row) => {
    const type = asStr(row.type);
    const label =
      asNullableStr(row.label) ??
      (type === "deposit"
        ? "Deposit"
        : type === "campaign_funding"
          ? "Campaign allocation"
          : type === "refund"
            ? "Campaign refund"
            : type);
    const amountCents = asNum(row.amount_cents, 0);
    const positive = amountCents >= 0;
    return {
      id: asStr(row.id),
      label,
      type,
      status: asStr(row.status),
      amountCents,
      amount: (positive ? "+" : "−") + formatMoney(Math.abs(amountCents)),
      positive,
      date: new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" }).format(
        new Date(asStr(row.created_at)),
      ),
    };
  });
}

export async function getBrandWalletBalance(ownerUserId: string) {
  const row = await tryDb(async () => {
    const brandRes = await db.execute({
      sql: "SELECT id FROM brands WHERE owner_user_id = ? ORDER BY created_at ASC LIMIT 1",
      args: [ownerUserId],
    });
    const brand = brandRes.rows[0];
    if (!brand) return 0;

    const res = await db.execute({
      sql: `SELECT COALESCE(SUM(amount_cents), 0) AS balance_cents
            FROM brand_wallet_transactions
            WHERE brand_id = ? AND status = 'completed'`,
      args: [asStr(brand.id)],
    });
    return asNum(res.rows[0]?.balance_cents, 0);
  });

  return formatMoney(row ?? 0);
}

export async function listLiveMissions() {
  const rows = await tryDb(async () => {
    const res = await db.execute({
      sql: `${MISSION_SELECT} WHERE m.status = 'live' ORDER BY m.created_at DESC`,
      args: [],
    });
    return res.rows;
  });

  // Only fall back to demo data when the query itself failed (rows === null).
  // A healthy query that legitimately found zero live missions should render
  // an empty state, not resurrect fake campaigns creators can't actually submit to.
  return rows === null ? missions.filter((mission) => mission.status === "Live") : rows.map(mapMission);
}

export async function findMission(id: string) {
  const row = await tryDb(async () => {
    const res = await db.execute({
      sql: `${MISSION_SELECT} WHERE m.id = ? AND m.status = 'live' LIMIT 1`,
      args: [id],
    });
    return res.rows[0] ?? null;
  });

  return row ? mapMission(row) : getMission(id);
}

export async function findMissionForBrand(id: string, ownerUserId: string) {
  const row = await tryDb(async () => {
    const brandRes = await db.execute({
      sql: "SELECT id FROM brands WHERE owner_user_id = ?",
      args: [ownerUserId],
    });
    const brandIds = brandRes.rows.map((b) => asStr(b.id));
    if (brandIds.length === 0) return null;

    const res = await db.execute({
      sql: `${MISSION_SELECT} WHERE m.id = ? AND m.brand_id IN (${placeholders(brandIds.length)}) LIMIT 1`,
      args: [id, ...brandIds],
    });
    return res.rows[0] ?? null;
  });

  return row ? mapMission(row) : null;
}

export async function findMissionForOps(id: string) {
  const row = await tryDb(async () => {
    const res = await db.execute({
      sql: `${MISSION_SELECT} WHERE m.id = ? LIMIT 1`,
      args: [id],
    });
    return res.rows[0] ?? null;
  });

  return row ? mapMission(row) : getMission(id);
}

export async function listSubmissions() {
  const rows = await tryDb(async () => {
    const res = await db.execute({
      sql: `${SUBMISSION_SELECT} ORDER BY s.submitted_at DESC`,
      args: [],
    });
    return res.rows;
  });

  // Same reasoning as listLiveMissions: only fall back to mock data when the
  // query genuinely failed, not when it legitimately found zero submissions —
  // otherwise the admin queue shows fake, un-actionable rows that 404 on review.
  return rows === null ? submissions : rows.map(mapSubmission);
}

export async function listMissionSubmissions(missionId: string) {
  const rows = await tryDb(async () => {
    const res = await db.execute({
      sql: `${SUBMISSION_SELECT} WHERE s.mission_id = ? ORDER BY s.submitted_at DESC`,
      args: [missionId],
    });
    return res.rows;
  });

  return rows ? rows.map(mapSubmission) : submissions.filter((submission) => submission.missionId === missionId);
}

export async function listCreatorSubmissions(userId: string) {
  const rows = await tryDb(async () => {
    const creator = await getCreatorRecord(userId);
    if (!creator) return [] as Row[];

    const res = await db.execute({
      sql: `${SUBMISSION_SELECT} WHERE s.creator_id = ? ORDER BY s.submitted_at DESC`,
      args: [creator.id],
    });
    return res.rows;
  });

  return rows ? rows.map(mapSubmission) : submissions;
}

export async function findSubmission(id: string) {
  const row = await tryDb(async () => {
    const res = await db.execute({
      sql: `${SUBMISSION_SELECT} WHERE s.id = ? LIMIT 1`,
      args: [id],
    });
    return res.rows[0] ?? null;
  });

  return row ? mapSubmission(row) : submissions.find((submission) => submission.id === id) ?? null;
}

export async function findSubmissionForCreator(id: string, userId: string) {
  const row = await tryDb(async () => {
    const creator = await getCreatorRecord(userId);
    if (!creator) return null;

    const res = await db.execute({
      sql: `${SUBMISSION_SELECT} WHERE s.id = ? AND s.creator_id = ? LIMIT 1`,
      args: [id, creator.id],
    });
    return res.rows[0] ?? null;
  });

  return row ? mapSubmission(row) : null;
}

export async function findSubmissionForAdmin(id: string) {
  return findSubmission(id);
}

export async function listScoreRules() {
  return scoreRules;
}

export async function listWalletTransactions() {
  return walletTransactions;
}

export async function listCreatorWalletTransactions(userId: string) {
  const rows = await tryDb(async () => {
    const creator = await getCreatorRecord(userId);
    if (!creator) return [] as Row[];

    const res = await db.execute({
      sql: `SELECT id, amount_cents, status, label
            FROM wallet_transactions
            WHERE creator_id = ?
            ORDER BY created_at DESC`,
      args: [creator.id],
    });
    return res.rows;
  });

  return rows
    ? rows.map(mapWalletTransaction)
    : walletTransactions.map((transaction) => ({
        ...transaction,
        amountCents: parseMoney(transaction.amount),
      }));
}

export async function getCreatorWalletSummary(userId: string) {
  const transactions = await listCreatorWalletTransactions(userId);
  const totals = transactions.reduce(
    (sum, transaction) => {
      if (transaction.status === "Available") sum.available += transaction.amountCents ?? 0;
      if (transaction.status === "Pending") sum.pending += transaction.amountCents ?? 0;
      if (transaction.status === "Paid") sum.paid += Math.abs(transaction.amountCents ?? 0);
      return sum;
    },
    { available: 0, pending: 0, paid: 0 },
  );

  return {
    ...totals,
    availableLabel: formatMoney(totals.available),
    pendingLabel: formatMoney(totals.pending),
    paidLabel: formatMoney(totals.paid),
  };
}

export async function missionTitle(id: string) {
  const title = await tryDb(async () => {
    const res = await db.execute({
      sql: "SELECT title FROM missions WHERE id = ? LIMIT 1",
      args: [id],
    });
    return asNullableStr(res.rows[0]?.title) ?? undefined;
  });

  return title ?? getMissionTitle(id);
}

export async function getCreatorProfile(userId: string) {
  const row = await tryDb(() => getCreatorRecord(userId));

  return row
    ? {
        id: row.id,
        displayName: row.display_name,
        tiktokHandle: row.tiktok_handle,
        tiktokUsername: row.tiktok_username,
        tiktokAvatarUrl: row.tiktok_avatar_url,
        verifiedAt: row.tiktok_verified_at,
        spotifyConnected: Boolean(row.spotify_connected_at),
        spotifyDisplayName: row.spotify_display_name,
      }
    : null;
}

// Spotify state the campaign page needs for the logged-in creator: whether they
// have connected Spotify at all, and whether they've already done this mission's
// follow action. Returns nulls for non-creators / not-logged-in.
export async function getCreatorSpotifyMissionState(userId: string, missionId: string) {
  return (
    (await tryDb(async () => {
      const creatorRes = await db.execute({
        sql: "SELECT id, spotify_connected_at FROM creators WHERE user_id = ? LIMIT 1",
        args: [userId],
      });
      const creator = creatorRes.rows[0];
      if (!creator) return { connected: false, followed: false };

      const connected = Boolean(creator.spotify_connected_at);
      if (!connected) return { connected: false, followed: false };

      const actionRes = await db.execute({
        sql: "SELECT id FROM spotify_campaign_actions WHERE mission_id = ? AND creator_id = ? LIMIT 1",
        args: [missionId, asStr(creator.id)],
      });

      return { connected: true, followed: actionRes.rows.length > 0 };
    })) ?? { connected: false, followed: false }
  );
}

function startOfCurrentMonth() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
}

// Counts by users.role so this matches getAdminSignupStats — the creators/brands
// profile tables are only populated once a user completes onboarding (links
// TikTok, creates a mission, etc.), so counting those tables directly used to
// silently hide signed-up users who hadn't finished setup yet.
export async function listAdminCreators() {
  const rows = await tryDb(async () => {
    const res = await db.execute({
      sql: `SELECT u.id, u.email, c.display_name, c.tiktok_handle, c.tiktok_verified_at
            FROM users u
            LEFT JOIN creators c ON c.user_id = u.id
            WHERE u.role = 'creator'
            ORDER BY u.created_at DESC
            LIMIT 100`,
      args: [],
    });
    return res.rows;
  });

  return (rows ?? []).map((row) => {
    const email = asStr(row.email);
    const displayName = asNullableStr(row.display_name);
    const tiktokHandle = asNullableStr(row.tiktok_handle);
    const verifiedAt = asNullableStr(row.tiktok_verified_at);
    const hasProfile = displayName !== null || tiktokHandle !== null;
    return {
      id: asStr(row.id),
      name: displayName ?? email.split("@")[0],
      handle: tiktokHandle ?? "—",
      kyc: verifiedAt ? "Verified" : "Not started",
      kycColor: (verifiedAt ? "green" : "gray") as "green" | "gray",
      status: hasProfile ? "Active" : "Pending setup",
      statusColor: (hasProfile ? "green" : "orange") as "green" | "orange",
    };
  });
}

export async function listAdminBrands() {
  const rows = await tryDb(async () => {
    const res = await db.execute({
      sql: `SELECT u.id, u.email, b.name, b.category
            FROM users u
            LEFT JOIN brands b ON b.owner_user_id = u.id
            WHERE u.role = 'brand'
            ORDER BY u.created_at DESC
            LIMIT 100`,
      args: [],
    });
    return res.rows;
  });

  return (rows ?? []).map((row) => {
    const email = asStr(row.email);
    const brandName = asNullableStr(row.name);
    const category = asNullableStr(row.category);
    const hasProfile = brandName !== null;
    return {
      id: asStr(row.id),
      name: brandName ?? email.split("@")[0],
      industry: category ?? "—",
      status: hasProfile ? "Active" : "Pending setup",
      statusColor: (hasProfile ? "green" : "orange") as "green" | "orange",
    };
  });
}

export async function getPlatformWalletStats() {
  const result = await tryDb(async () => {
    const monthStart = startOfCurrentMonth();

    // Use SQLite datetime() on both sides so 'YYYY-MM-DD HH:MM:SS' (from
    // DEFAULT CURRENT_TIMESTAMP) and ISO-8601 'YYYY-MM-DDTHH:MM:SS.sssZ' compare
    // consistently in UTC.
    const [brandRes, creatorRes, allBrandRes] = await Promise.all([
      db.execute({
        sql: `SELECT COALESCE(SUM(amount_cents), 0) AS deposits
              FROM brand_wallet_transactions
              WHERE type = 'deposit'
                AND status = 'completed'
                AND datetime(created_at) >= datetime(?)`,
        args: [monthStart],
      }),
      db.execute({
        sql: `SELECT COALESCE(SUM(amount_cents), 0) AS paid_to_creators
              FROM wallet_transactions
              WHERE status = 'paid'
                AND datetime(created_at) >= datetime(?)`,
        args: [monthStart],
      }),
      // Float is a running balance, so it must sum every completed brand
      // transaction ever — not just this month's. A month-to-date float
      // double-counts campaign debits against deposits made in prior months.
      db.execute({
        sql: `SELECT COALESCE(SUM(amount_cents), 0) AS brand_float
              FROM brand_wallet_transactions
              WHERE status = 'completed'`,
        args: [],
      }),
    ]);

    const deposits = asNum(brandRes.rows[0]?.deposits, 0);
    const paidToCreators = asNum(creatorRes.rows[0]?.paid_to_creators, 0);
    const brandFloat = asNum(allBrandRes.rows[0]?.brand_float, 0);

    return { deposits, paidToCreators, float: Math.max(0, brandFloat) };
  });

  const walletStats = result ?? { deposits: 0, paidToCreators: 0, float: 0 };
  return {
    depositsLabel: formatMoney(walletStats.deposits),
    paidToCreatorsLabel: formatMoney(walletStats.paidToCreators),
    floatLabel: formatMoney(walletStats.float),
  };
}

export async function listPlatformPayoutQueue() {
  const rows = await tryDb(async () => {
    const res = await db.execute({
      sql: `SELECT wt.id, wt.amount_cents, wt.status, wt.label,
                   c.display_name AS creator_display_name,
                   c.tiktok_handle AS creator_tiktok_handle
            FROM wallet_transactions wt
            LEFT JOIN creators c ON c.id = wt.creator_id
            WHERE wt.status IN ('available', 'paid')
            ORDER BY wt.created_at DESC
            LIMIT 20`,
      args: [],
    });
    return res.rows;
  });

  return (rows ?? []).map((row) => {
    const status = asStr(row.status);
    return {
      id: asStr(row.id),
      handle: asNullableStr(row.creator_tiktok_handle) ?? "—",
      name: asNullableStr(row.creator_display_name) ?? "Creator",
      amount: formatMoney(asNum(row.amount_cents, 0)),
      label: asNullableStr(row.label) ?? "Reward",
      state: (status === "paid" ? "complete" : "processing") as "processing" | "complete" | "failed",
      stateLabel: status === "paid" ? "Complete" : "Pending payout",
    };
  });
}

// Groups pending wallet transactions (i.e. requested withdrawals) by creator,
// with the bank details the admin needs to send the payout.
export async function listWithdrawalRequests() {
  const result = await tryDb(async () => {
    const res = await db.execute({
      sql: `SELECT wt.amount_cents, wt.creator_id,
                   c.display_name AS creator_display_name,
                   c.tiktok_handle AS creator_tiktok_handle
            FROM wallet_transactions wt
            LEFT JOIN creators c ON c.id = wt.creator_id
            WHERE wt.status = 'pending'`,
      args: [],
    });

    if (res.rows.length === 0) return [];

    const byCreator = new Map<string, { name: string; handle: string; total: number }>();
    for (const row of res.rows) {
      const creatorId = asStr(row.creator_id);
      const current = byCreator.get(creatorId) ?? {
        name: asNullableStr(row.creator_display_name) ?? "Creator",
        handle: asNullableStr(row.creator_tiktok_handle) ?? "—",
        total: 0,
      };
      current.total += asNum(row.amount_cents, 0);
      byCreator.set(creatorId, current);
    }

    const creatorIds = [...byCreator.keys()];
    const profileRes = await db.execute({
      sql: `SELECT creator_id, bank_name, bank_code, account_number, account_name
            FROM creator_payout_profiles
            WHERE creator_id IN (${placeholders(creatorIds.length)})`,
      args: creatorIds,
    });

    const bankByCreator = new Map(
      profileRes.rows.map((p) => [asStr(p.creator_id), p]),
    );

    return creatorIds.map((id) => {
      const group = byCreator.get(id)!;
      const bank = bankByCreator.get(id);
      return {
        creatorId: id,
        name: group.name,
        handle: group.handle,
        amountLabel: formatMoney(group.total),
        bankName: asNullableStr(bank?.bank_name) ?? "—",
        accountNumber: asNullableStr(bank?.account_number) ?? "—",
        accountName: asNullableStr(bank?.account_name) ?? "—",
      };
    });
  });

  return result ?? [];
}

export async function getAdminSignupStats() {
  const result = await tryDb(async () => {
    const [creatorRes, brandRes] = await Promise.all([
      db.execute({
        sql: "SELECT COUNT(*) AS count FROM users WHERE role = 'creator'",
        args: [],
      }),
      db.execute({
        sql: "SELECT COUNT(*) AS count FROM users WHERE role = 'brand'",
        args: [],
      }),
    ]);
    const creatorCount = asNum(creatorRes.rows[0]?.count, 0);
    const brandCount = asNum(brandRes.rows[0]?.count, 0);
    return {
      creatorCount,
      brandCount,
      total: creatorCount + brandCount,
    };
  });

  return result ?? { creatorCount: 0, brandCount: 0, total: 0 };
}

export async function listRejectedSubmissionsForDisputes() {
  const rows = await tryDb(async () => {
    const res = await db.execute({
      sql: `SELECT
              s.id,
              c.display_name AS creator_display_name,
              c.tiktok_handle AS creator_tiktok_handle,
              m.title AS mission_title,
              b.name AS mission_brand_name,
              sr.reason AS review_reason
            FROM submissions s
            LEFT JOIN creators c ON c.id = s.creator_id
            LEFT JOIN missions m ON m.id = s.mission_id
            LEFT JOIN brands b ON b.id = m.brand_id
            LEFT JOIN submission_reviews sr
              ON sr.id = (
                SELECT sr2.id
                FROM submission_reviews sr2
                WHERE sr2.submission_id = s.id
                ORDER BY sr2.created_at DESC
                LIMIT 1
              )
            WHERE s.status = 'rejected'
            ORDER BY s.submitted_at DESC
            LIMIT 20`,
      args: [],
    });
    return res.rows;
  });

  return (rows ?? []).map((row) => {
    const missionTitleVal = asNullableStr(row.mission_title);
    const brandName = asNullableStr(row.mission_brand_name);
    return {
      id: asStr(row.id),
      handle: asNullableStr(row.creator_tiktok_handle) ?? "@creator",
      name: asNullableStr(row.creator_display_name) ?? "Creator",
      campaign: missionTitleVal ? `${missionTitleVal}${brandName ? ` · ${brandName}` : ""}` : "—",
      reason: asNullableStr(row.review_reason) ?? "No reason recorded.",
    };
  });
}

export async function getCreatorPayoutReadiness(userId: string) {
  const row = await tryDb(async () => {
    const creator = await getCreatorRecord(userId);
    if (!creator) return null;

    const [payoutRes, identityRes] = await Promise.all([
      db.execute({
        sql: `SELECT bank_name, account_number, account_name, verified_at
              FROM creator_payout_profiles
              WHERE creator_id = ?
              LIMIT 1`,
        args: [creator.id],
      }),
      db.execute({
        sql: `SELECT legal_name, nin, status, verified_at
              FROM creator_identity_verifications
              WHERE creator_id = ?
              LIMIT 1`,
        args: [creator.id],
      }),
    ]);

    return {
      payout: payoutRes.rows[0] ?? null,
      identity: identityRes.rows[0] ?? null,
    };
  });

  const identityStatus = asNullableStr(row?.identity?.status);
  return {
    bankReady: Boolean(row?.payout),
    identityReady: identityStatus === "verified" || identityStatus === "pending",
    bankName: asNullableStr(row?.payout?.bank_name) ?? undefined,
    accountName: asNullableStr(row?.payout?.account_name) ?? undefined,
    accountNumber: asNullableStr(row?.payout?.account_number) ?? undefined,
    legalName: asNullableStr(row?.identity?.legal_name) ?? undefined,
    nin: asNullableStr(row?.identity?.nin) ?? undefined,
    identityStatus: identityStatus ?? "not_started",
  };
}
