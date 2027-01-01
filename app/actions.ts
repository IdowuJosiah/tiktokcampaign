"use server";

import { randomUUID, timingSafeEqual } from "crypto";
import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  clearAppSession,
  getAppSession,
  requireRole,
  setAppSession,
} from "@/lib/auth";
import { db } from "@/lib/db";
import type { UserRole } from "@/lib/domain";
import {
  buildGoogleAuthorizeUrl,
  createPkcePair as createGooglePkcePair,
  createState as createGoogleState,
} from "@/lib/google";
import { extractErrorMessage } from "@/lib/errors";
import {
  extractSpotifyTrackId,
  fetchSpotifyTrackInfo,
  followArtist,
  isSpotifyTrackUrl,
  refreshSpotifyAccessToken,
} from "@/lib/spotify";
import {
  TransactionError,
  approveMissionTransaction,
  claimCreatorWithdrawal,
  closeMissionTransaction,
  reviewSubmissionTransaction,
} from "@/lib/transactions";

const DEMO_BRAND_EMAIL = "brand@voicerank.local";

// Dedicated admin-console credentials. In production, ADMIN_USERNAME and
// ADMIN_PASSWORD must be explicitly configured — never fall back to defaults.
// Local dev still defaults to admin/admin for convenience.
const ADMIN_USERNAME =
  process.env.ADMIN_USERNAME || (process.env.NODE_ENV === "production" ? "" : "admin");
const ADMIN_PASSWORD =
  process.env.ADMIN_PASSWORD || (process.env.NODE_ENV === "production" ? "" : "admin");
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@voicerank.local";

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

// Returns null (rather than silently coercing to 0) when the input has no
// digits at all or doesn't parse to a finite number — e.g. Number("") is 0,
// not NaN, so a naive Number.isFinite check can't tell "garbage" from "zero".
function parseCents(value: string): number | null {
  const trimmed = value.trim();
  if (!/\d/.test(trimmed)) return null;
  const amount = Number(trimmed.replace(/[^0-9.]/g, ""));
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

function parseNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!/\d/.test(trimmed)) return null;
  const amount = Number(trimmed.replace(/[^0-9]/g, ""));
  return Number.isFinite(amount) ? amount : null;
}

function checked(formData: FormData, key: string) {
  return formData.get(key) === "on";
}

function isTikTokUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      url.hostname === "tiktok.com" || url.hostname.endsWith(".tiktok.com")
    );
  } catch {
    return false;
  }
}

function isTikTokSoundUrl(value: string) {
  try {
    const url = new URL(value);
    const isTikTokHost =
      url.hostname === "tiktok.com" || url.hostname.endsWith(".tiktok.com");
    return (
      isTikTokHost &&
      (url.pathname.includes("/music/") || url.pathname.includes("/sound/"))
    );
  } catch {
    return false;
  }
}

function extractSoundKeyword(soundUrl: string): string | null {
  try {
    const url = new URL(soundUrl);
    const segments = url.pathname.split("/").filter(Boolean);
    const slug = segments[segments.length - 1] ?? "";
    const withoutTrailingId = slug.replace(/-\d+$/, "");
    const keyword = withoutTrailingId.replace(/-/g, " ").trim().toLowerCase();
    return keyword.length > 2 ? keyword : null;
  } catch {
    return null;
  }
}

const MAX_TITLE_LENGTH = 80;
const MAX_BRIEF_LENGTH = 2000;
const MAX_HASHTAG_LENGTH = 50;
const MAX_RULE_LENGTH = 200;

function writeErrorRedirect(path: string, error: unknown): never {
  const message = extractErrorMessage(error, "Unable to reach Supabase.");
  console.error("Database write failed:", message, error);
  const code =
    message.toLowerCase().includes("abort") ||
    message.toLowerCase().includes("timeout") ||
    message.toLowerCase().includes("upstream")
      ? "timeout"
      : message.toLowerCase().includes("schema cache")
        ? "schema_cache_stale"
        : message.toLowerCase().includes("payout_per_3_submissions_cents") ||
            message.toLowerCase().includes("views_per_submission")
          ? "campaign_columns_missing"
          : message.toLowerCase().includes("creator_payout_profiles") ||
              message.toLowerCase().includes("creator_identity_verifications")
            ? "payout_tables_missing"
            : message.toLowerCase().includes("out of range") ||
                message.toLowerCase().includes("integer")
              ? "campaign_amount_too_large"
              : (message.toLowerCase().includes("duplicate key") ||
                    message.toLowerCase().includes("unique constraint")) &&
                  message.toLowerCase().includes("submissions")
                ? "duplicate_submission"
                : "write_failed";

  redirect(`${path}?error=${code}`);
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const msg = error instanceof Error ? error.message : String(error);
  return (
    code === "23505" ||
    code.startsWith("SQLITE_CONSTRAINT") ||
    msg.toLowerCase().includes("unique constraint")
  );
}

function authErrorRedirect(path: string, error: unknown): never {
  const message =
    error instanceof Error ? error.message : "Authentication failed.";
  const code =
    message.toLowerCase().includes("invalid") ||
    message.toLowerCase().includes("credentials")
      ? "invalid_credentials"
      : message.toLowerCase().includes("already")
        ? "already_registered"
        : "auth_failed";

  redirect(`${path}?error=${code}`);
}

function normalizeRole(role: unknown): UserRole {
  return role === "brand" || role === "admin" ? role : "creator";
}

async function ensureUser(email: string, role: UserRole) {
  const existingRes = await db.execute({
    sql: "SELECT id, role FROM users WHERE email = ? LIMIT 1",
    args: [email],
  });
  const existingUser = existingRes.rows[0];
  if (existingUser) {
    return {
      id: String(existingUser.id),
      role: normalizeRole(existingUser.role),
    };
  }

  const id = randomUUID();
  try {
    await db.execute({
      sql: "INSERT INTO users (id, email, role) VALUES (?, ?, ?)",
      args: [id, email, role],
    });
    return { id, role };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const racedRes = await db.execute({
        sql: "SELECT id, role FROM users WHERE email = ? LIMIT 1",
        args: [email],
      });
      const raced = racedRes.rows[0];
      if (raced) {
        return { id: String(raced.id), role: normalizeRole(raced.role) };
      }
    }
    throw error;
  }
}

async function ensureBrandForUser(brandName: string, ownerUserId?: string) {
  const brandOwnerUserId =
    ownerUserId ?? (await ensureUser(DEMO_BRAND_EMAIL, "brand")).id;

  const existingRes = await db.execute({
    sql: "SELECT id FROM brands WHERE owner_user_id = ? ORDER BY created_at ASC LIMIT 1",
    args: [brandOwnerUserId],
  });
  const existingBrand = existingRes.rows[0];
  if (existingBrand) {
    const existingId = String(existingBrand.id);
    if (brandName) {
      await db.execute({
        sql: "UPDATE brands SET name = ? WHERE id = ?",
        args: [brandName, existingId],
      });
    }
    return existingId;
  }

  const id = randomUUID();
  try {
    await db.execute({
      sql: "INSERT INTO brands (id, owner_user_id, name, category) VALUES (?, ?, ?, ?)",
      args: [id, brandOwnerUserId, brandName || "Demo Brand", "Consumer"],
    });
    return id;
  } catch (error) {
    // brands.owner_user_id is unique, so a concurrent request that raced us to
    // create this brand triggers a unique-violation here instead of a
    // duplicate row — fall back to fetching the row the other request created.
    if (isUniqueConstraintError(error)) {
      const racedRes = await db.execute({
        sql: "SELECT id FROM brands WHERE owner_user_id = ? ORDER BY created_at ASC LIMIT 1",
        args: [brandOwnerUserId],
      });
      const racedBrand = racedRes.rows[0];
      if (racedBrand) return String(racedBrand.id);
    }
    throw error;
  }
}

async function getBrandWalletBalanceCents(brandId: string) {
  const res = await db.execute({
    sql: "SELECT COALESCE(SUM(amount_cents), 0) AS balance_cents FROM brand_wallet_transactions WHERE brand_id = ? AND status = 'completed'",
    args: [brandId],
  });
  return Number(res.rows[0]?.balance_cents ?? 0);
}

async function ensureCreatorForUser(
  userId: string,
  handle: string,
  displayName?: string,
) {
  const normalizedHandle = handle.startsWith("@") ? handle : `@${handle}`;
  const existingRes = await db.execute({
    sql: "SELECT id FROM creators WHERE user_id = ? LIMIT 1",
    args: [userId],
  });
  const existingCreator = existingRes.rows[0];

  if (existingCreator) {
    const existingId = String(existingCreator.id);
    await db.execute({
      sql: "UPDATE creators SET display_name = ?, tiktok_handle = ?, tiktok_verified_at = NULL WHERE id = ?",
      args: [
        displayName || normalizedHandle.replace("@", ""),
        normalizedHandle,
        existingId,
      ],
    });
    return existingId;
  }

  const id = randomUUID();
  try {
    await db.execute({
      sql: "INSERT INTO creators (id, user_id, display_name, tiktok_handle, country) VALUES (?, ?, ?, ?, ?)",
      args: [
        id,
        userId,
        displayName || normalizedHandle.replace("@", ""),
        normalizedHandle,
        "NG",
      ],
    });
    return id;
  } catch (error) {
    // creators.user_id is unique, so a request that raced us to create this
    // creator triggers a unique violation. Fall back to the row the other
    // request made. A unique violation on tiktok_handle won't match by
    // user_id, so that (and any other error) is re-thrown.
    if (isUniqueConstraintError(error)) {
      const racedRes = await db.execute({
        sql: "SELECT id FROM creators WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
        args: [userId],
      });
      const racedCreator = racedRes.rows[0];
      if (racedCreator) return String(racedCreator.id);
    }
    throw error;
  }
}

async function ensureTemporaryCreatorForUser(userId: string, email: string) {
  const existingRes = await db.execute({
    sql: "SELECT id FROM creators WHERE user_id = ? LIMIT 1",
    args: [userId],
  });
  const existingCreator = existingRes.rows[0];
  if (existingCreator) return String(existingCreator.id);

  const fallbackName = email.split("@")[0] || "creator";
  return ensureCreatorForUser(
    userId,
    `@voicerank_${userId.slice(0, 8)}`,
    fallbackName,
  );
}

export async function createMission(formData: FormData) {
  const session = await requireRole("brand");

  const title = asString(formData, "title");
  const brief = asString(formData, "brief");
  const requiredHashtag = asString(formData, "requiredHashtag");
  const requiredSound = asString(formData, "requiredSound");
  const spotifyTrackUrl = asString(formData, "spotifyTrackUrl");
  const rewardPoolCents = parseCents(asString(formData, "rewardPool"));
  const minFollowerCountRaw = asString(formData, "minFollowerCount");
  const minFollowerCount = minFollowerCountRaw ? parseNumber(minFollowerCountRaw) : 0;
  const minVideoSecondsRaw = asString(formData, "minVideoSeconds");
  const minVideoSeconds = minVideoSecondsRaw ? parseNumber(minVideoSecondsRaw) : 0;

  // Parse up to 5 payout tiers — rows where either field is blank are skipped.
  const rawTiers = [0, 1, 2, 3, 4].flatMap((i) => {
    const views = parseNumber(asString(formData, `tier_views_${i}`));
    const payout = parseCents(asString(formData, `tier_payout_${i}`));
    if (views === null && payout === null) return [];
    return [{ views, payout }];
  });

  const rules = asString(formData, "rules")
    .split("\n")
    .map((rule) => rule.trim())
    .filter(Boolean);

  if (title.length > MAX_TITLE_LENGTH) {
    redirect("/brand/missions/new?error=title_too_long");
  }
  if (brief.length > MAX_BRIEF_LENGTH) {
    redirect("/brand/missions/new?error=brief_too_long");
  }
  if (requiredHashtag.length > MAX_HASHTAG_LENGTH) {
    redirect("/brand/missions/new?error=hashtag_too_long");
  }
  if (rules.some((rule) => rule.length > MAX_RULE_LENGTH)) {
    redirect("/brand/missions/new?error=rule_too_long");
  }
  if (requiredSound && !isTikTokSoundUrl(requiredSound)) {
    redirect("/brand/missions/new?error=invalid_sound_url");
  }
  if (spotifyTrackUrl && !isSpotifyTrackUrl(spotifyTrackUrl)) {
    redirect("/brand/missions/new?error=invalid_spotify_url");
  }
  if (rewardPoolCents === null || rewardPoolCents <= 0) {
    redirect("/brand/missions/new?error=invalid_reward_pool");
  }
  if (minFollowerCount === null || minFollowerCount < 0) {
    redirect("/brand/missions/new?error=invalid_min_follower_count");
  }
  if (minVideoSeconds === null || minVideoSeconds < 0) {
    redirect("/brand/missions/new?error=invalid_min_video_seconds");
  }
  if (rawTiers.length === 0) {
    redirect("/brand/missions/new?error=no_payout_tiers");
  }
  if (rawTiers.some((t) => t.views === null || t.views < 0)) {
    redirect("/brand/missions/new?error=invalid_tier_views");
  }
  if (rawTiers.some((t) => t.payout === null || t.payout <= 0)) {
    redirect("/brand/missions/new?error=invalid_tier_payout");
  }

  // Safe to assert after validation above.
  const tiers = (rawTiers as { views: number; payout: number }[])
    .sort((a, b) => a.views - b.views);

  const viewThresholds = tiers.map((t) => t.views);
  if (new Set(viewThresholds).size !== viewThresholds.length) {
    redirect("/brand/missions/new?error=duplicate_tier_views");
  }
  if (tiers.some((t) => t.payout > rewardPoolCents)) {
    redirect("/brand/missions/new?error=payout_exceeds_pool");
  }

  let brandId: string;
  try {
    brandId = await ensureBrandForUser(
      asString(formData, "brandName"),
      session.id,
    );
  } catch (error) {
    writeErrorRedirect("/brand/missions/new", error);
  }

  const balanceCents = await getBrandWalletBalanceCents(brandId).catch(() => 0);
  if (rewardPoolCents > balanceCents) {
    redirect("/brand/missions/new?error=insufficient_wallet_balance");
  }

  // Resolve the optional Spotify track to its name + primary artist so creators
  // see what they're following, and the follow action knows which artist id to
  // target. Lookup failure is surfaced rather than silently dropping the track.
  let spotifyFields: {
    spotify_track_url: string;
    spotify_track_id: string;
    spotify_track_name: string;
    spotify_artist_id: string;
    spotify_artist_name: string;
  } | null = null;
  if (spotifyTrackUrl) {
    const trackId = extractSpotifyTrackId(spotifyTrackUrl);
    try {
      const info = await fetchSpotifyTrackInfo(trackId!);
      spotifyFields = {
        spotify_track_url: spotifyTrackUrl,
        spotify_track_id: info.trackId,
        spotify_track_name: info.trackName,
        spotify_artist_id: info.artistId,
        spotify_artist_name: info.artistName,
      };
    } catch (error) {
      console.error("Spotify track lookup failed:", error);
      redirect("/brand/missions/new?error=spotify_lookup_failed");
    }
  }

  try {
    const deadline =
      asString(formData, "deadline") ||
      new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    // Funds are not deducted here — the reward pool is debited from the brand
    // wallet only when an admin approves the campaign (see approveMission), so
    // rejected or abandoned drafts never move money.
    await db.execute({
      sql: `INSERT INTO missions (
              id, brand_id, title, brief, reward_pool_cents,
              payout_per_3_submissions_cents, minimum_views, views_per_submission,
              payout_tiers, deadline, status, required_hashtag, required_sound,
              minimum_follower_count, minimum_video_seconds, disclosure_required,
              rules, spotify_track_url, spotify_track_id, spotify_track_name,
              spotify_artist_id, spotify_artist_name
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(),
        brandId,
        title,
        brief,
        rewardPoolCents,
        // Store first (lowest) tier in the legacy single-value columns for
        // backwards compatibility with existing queries and admin tooling.
        tiers[0].payout,
        tiers[0].views,
        tiers[0].views,
        JSON.stringify(tiers.map((t) => ({ min_views: t.views, payout_per_3_cents: t.payout }))),
        deadline,
        requiredHashtag,
        requiredSound || null,
        minFollowerCount || null,
        minVideoSeconds || 0,
        JSON.stringify(rules),
        spotifyFields?.spotify_track_url ?? null,
        spotifyFields?.spotify_track_id ?? null,
        spotifyFields?.spotify_track_name ?? null,
        spotifyFields?.spotify_artist_id ?? null,
        spotifyFields?.spotify_artist_name ?? null,
      ],
    });

    revalidatePath("/");
    revalidatePath("/brand/missions");
    revalidatePath("/dashboard/brand");
  } catch (error) {
    writeErrorRedirect("/brand/missions/new", error);
  }

  redirect("/brand/missions");
}

export async function initiateBrandDeposit(formData: FormData) {
  const session = await requireRole("brand");
  const amountCents = parseCents(asString(formData, "amount")) ?? 0;

  if (amountCents < 100) {
    redirect("/brand/wallet?error=invalid_deposit_amount");
  }

  if (!process.env.PAYSTACK_SECRET_KEY) {
    redirect("/brand/wallet?error=deposit_key_missing");
  }

  let brandId: string;
  try {
    brandId = await ensureBrandForUser(
      asString(formData, "brandName"),
      session.id,
    );
  } catch (error) {
    const message = extractErrorMessage(error, "Could not resolve brand.");
    console.error(
      "Brand deposit initialization failed (brand lookup):",
      message,
    );
    const isWalletTableError =
      message.toLowerCase().includes("brand_wallet_transactions") ||
      message.toLowerCase().includes("relation");
    redirect(
      `/brand/wallet?error=${isWalletTableError ? "wallet_table_missing" : "deposit_init_failed"}`,
    );
  }

  const headerStore = await headers();
  const origin =
    headerStore.get("origin") ??
    process.env.NEXT_PUBLIC_SITE_URL ??
    "http://localhost:3000";
  const reference = `brand_${brandId.slice(0, 8)}_${Date.now()}`;

  let authorizationUrl: string;
  try {
    const { initializePaystackTransaction } = await import("@/lib/paystack");
    authorizationUrl = await initializePaystackTransaction({
      email: session.email,
      amountCents,
      reference,
      callbackUrl: `${origin}/api/paystack/callback`,
      metadata: { brand_id: brandId },
    });
  } catch (error) {
    const message = extractErrorMessage(
      error,
      "Could not initialize Paystack transaction.",
    );
    console.error("Brand deposit initialization failed (Paystack):", message);
    redirect("/brand/wallet?error=deposit_api_failed");
  }

  redirect(authorizationUrl);
}

export async function signUp(formData: FormData) {
  const role = asString(formData, "role") === "brand" ? "brand" : "creator";
  const email = asString(formData, "email").toLowerCase();
  const password = asString(formData, "password");
  const name = asString(formData, "name");
  const tiktokHandle = asString(formData, "tiktokHandle");

  try {
    if (!email || !password) {
      throw new Error("Invalid credentials.");
    }

    const existingRes = await db.execute({
      sql: "SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1",
      args: [email],
    });
    if (existingRes.rows.length > 0) {
      throw new Error("User already registered.");
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const userId = randomUUID();

    try {
      await db.execute({
        sql: "INSERT INTO users (id, email, role, password_hash) VALUES (?, ?, ?, ?)",
        args: [userId, email, role, passwordHash],
      });
    } catch (insertError) {
      if (isUniqueConstraintError(insertError)) {
        throw new Error("User already registered.");
      }
      throw insertError;
    }

    if (role === "creator" && tiktokHandle) {
      await ensureCreatorForUser(userId, tiktokHandle, name);
    }
    await setAppSession({ id: userId, email, role });
  } catch (error) {
    authErrorRedirect("/signup", error);
  }

  redirect(
    role === "brand"
      ? "/dashboard/brand"
      : tiktokHandle
        ? "/creator/profile"
        : "/dashboard/creator",
  );
}

export async function continueWithGoogle(formData: FormData) {
  const headerStore = await headers();
  const origin =
    headerStore.get("origin") ??
    process.env.NEXT_PUBLIC_SITE_URL ??
    "http://localhost:3000";
  const role = formData.get("role") === "brand" ? "brand" : "creator";

  const { codeVerifier, codeChallenge } = createGooglePkcePair();
  const state = createGoogleState();
  const redirectUri = `${origin}/auth/callback`;

  let authorizeUrl: string;
  try {
    authorizeUrl = buildGoogleAuthorizeUrl({
      state,
      codeChallenge,
      redirectUri,
    });
  } catch (error) {
    authErrorRedirect("/signup", error);
  }

  const cookieStore = await cookies();
  const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 10,
  };
  cookieStore.set("google_oauth_state", state, cookieOptions);
  cookieStore.set("google_oauth_code_verifier", codeVerifier, cookieOptions);
  cookieStore.set("google_oauth_role", role, cookieOptions);
  cookieStore.set("google_oauth_choose_role", "1", cookieOptions);

  redirect(authorizeUrl);
}

export async function chooseAccountRole(formData: FormData) {
  const session = await getAppSession();
  const role = asString(formData, "role") === "brand" ? "brand" : "creator";

  if (!session) {
    redirect("/login?error=login_required");
  }

  try {
    await db.execute({
      sql: "UPDATE users SET role = ? WHERE id = ?",
      args: [role, session.id],
    });
    await setAppSession({ ...session, role });
  } catch (error) {
    writeErrorRedirect("/onboarding/role", error);
  }

  redirect(role === "brand" ? "/dashboard/brand" : "/dashboard/creator");
}

const DEMO_ACCOUNTS: Record<string, UserRole> = {
  "creator@demo.com": "creator",
  "brand@demo.com": "brand",
  "admin@demo.com": "admin",
};

// Passwordless login for the fixed demo accounts on /login. Gated behind
// DEMO_LOGIN_ENABLED (off unless explicitly set) since a public,
// no-credential admin login button would otherwise be a real risk on a
// live production deployment. The email is bound per-button (see
// app/login/page.tsx) rather than read from form fields — a <button
// formAction={...}> can't carry its own name/value pair, since React
// overrides it with its own action-id encoding.
export async function demoLogIn(email: string) {
  const role = DEMO_ACCOUNTS[email];

  if (process.env.DEMO_LOGIN_ENABLED !== "true" || !role) {
    redirect("/login?error=demo_login_disabled");
  }

  let destination = "/dashboard/creator";
  try {
    const appUser = await ensureUser(email, role);
    if (appUser.role !== role) {
      await db.execute({
        sql: "UPDATE users SET role = ? WHERE id = ?",
        args: [role, appUser.id],
      });
    }
    await setAppSession({ id: appUser.id, email, role });
    destination = role === "admin" ? "/admin" : role === "brand" ? "/dashboard/brand" : "/dashboard/creator";
  } catch (error) {
    authErrorRedirect("/login", error);
  }

  redirect(destination);
}

export async function logIn(formData: FormData) {
  const email = asString(formData, "email").toLowerCase();
  const password = asString(formData, "password");
  let destination = "/creator/missions";

  try {
    const res = await db.execute({
      sql: "SELECT id, email, role, password_hash FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1",
      args: [email],
    });
    const user = res.rows[0];
    const passwordHash = user?.password_hash ? String(user.password_hash) : null;

    if (!user || !passwordHash) {
      throw new Error("Invalid login credentials.");
    }

    const passwordMatches = await bcrypt.compare(password, passwordHash);
    if (!passwordMatches) {
      throw new Error("Invalid login credentials.");
    }

    const effectiveRole = normalizeRole(user.role);
    await setAppSession({
      id: String(user.id),
      email: String(user.email),
      role: effectiveRole,
    });
    destination =
      effectiveRole === "admin"
        ? "/admin"
        : effectiveRole === "brand"
          ? "/dashboard/brand"
          : "/dashboard/creator";
  } catch (error) {
    authErrorRedirect("/login", error);
  }

  redirect(destination);
}

export async function adminLogIn(formData: FormData) {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    redirect("/admin/login?error=admin_not_configured");
  }

  const username = asString(formData, "username");
  const password = asString(formData, "password");

  // Compute both comparisons before branching so a mismatch doesn't reveal
  // via timing which field was wrong.
  const okUser = safeEqual(username, ADMIN_USERNAME);
  const okPass = safeEqual(password, ADMIN_PASSWORD);
  if (!okUser || !okPass) {
    redirect("/admin/login?error=invalid_admin_credentials");
  }

  try {
    // Bootstraps (or reuses) the admin users row so admin actions that
    // reference the reviewer's user id have a valid foreign key — no manual
    // SQL role-tagging needed.
    const admin = await ensureUser(ADMIN_EMAIL, "admin");
    if (admin.role !== "admin") {
      await db.execute({
        sql: "UPDATE users SET role = 'admin' WHERE id = ?",
        args: [admin.id],
      });
    }
    await setAppSession({ id: admin.id, email: ADMIN_EMAIL, role: "admin" });
  } catch (error) {
    authErrorRedirect("/admin/login", error);
  }

  redirect("/admin");
}

export async function submitTikTokVideo(formData: FormData) {
  const session = await requireRole("creator");

  let verifiedCreator: {
    id: string;
    tiktok_verified_at: string | null;
    tiktok_username: string | null;
    tiktok_handle: string | null;
    tiktok_access_token: string | null;
    tiktok_refresh_token: string | null;
    tiktok_token_expires_at: string | null;
  };
  try {
    const creatorRes = await db.execute({
      sql: `SELECT id, tiktok_verified_at, tiktok_username, tiktok_handle,
                   tiktok_access_token, tiktok_refresh_token, tiktok_token_expires_at
            FROM creators
            WHERE user_id = ?
            LIMIT 1`,
      args: [session.id],
    });
    const row = creatorRes.rows[0];
    if (!row) redirect("/submit?error=tiktok_required");
    verifiedCreator = {
      id: String(row.id),
      tiktok_verified_at: row.tiktok_verified_at ? String(row.tiktok_verified_at) : null,
      tiktok_username: row.tiktok_username ? String(row.tiktok_username) : null,
      tiktok_handle: row.tiktok_handle ? String(row.tiktok_handle) : null,
      tiktok_access_token: row.tiktok_access_token ? String(row.tiktok_access_token) : null,
      tiktok_refresh_token: row.tiktok_refresh_token ? String(row.tiktok_refresh_token) : null,
      tiktok_token_expires_at: row.tiktok_token_expires_at ? String(row.tiktok_token_expires_at) : null,
    };
  } catch (error) {
    writeErrorRedirect("/submit", error);
  }

  if (!verifiedCreator.tiktok_verified_at) {
    redirect("/submit?error=tiktok_required");
  }

  const ownerHandle = (
    verifiedCreator.tiktok_username ||
    verifiedCreator.tiktok_handle?.replace(/^@/, "") ||
    ""
  ).toLowerCase();
  if (!ownerHandle) {
    redirect("/submit?error=tiktok_required");
  }

  const missionId = asString(formData, "missionId");
  if (!uuidPattern.test(missionId)) {
    redirect("/submit?error=invalid_mission");
  }

  const creatorId = verifiedCreator.id;
  const links = formData
    .getAll("tiktokUrl")
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim().replace(/\/$/, ""))
    .filter(Boolean);
  const uniqueLinks = Array.from(new Set(links));

  if (
    links.length === 0 ||
    links.length !== uniqueLinks.length ||
    uniqueLinks.some((link) => !isTikTokUrl(link))
  ) {
    redirect("/submit?error=invalid_tiktok_links");
  }

  if (uniqueLinks.length < 3) {
    redirect("/submit?error=minimum_links");
  }

  const {
    fetchTikTokVideoAuthor,
    findTikTokVideoByShareUrl,
    refreshTikTokAccessToken,
  } = await import("@/lib/tiktok");
  const authors = await Promise.all(
    uniqueLinks.map((link) => fetchTikTokVideoAuthor(link).catch(() => null)),
  );
  if (authors.some((author) => author !== ownerHandle)) {
    redirect("/submit?error=tiktok_ownership_mismatch");
  }

  // View-count and sound validation both depend on the TikTok API, which requires
  // a live access/refresh token pair. Without them there is no way to check a
  // mission's minimum-views requirement, so submissions can't silently skip
  // validation just because tokens are missing — the creator must reconnect.
  if (!verifiedCreator.tiktok_access_token || !verifiedCreator.tiktok_refresh_token) {
    redirect("/submit?error=tiktok_reconnect_required");
  }

  let soundFlags: boolean[] | null = null;
  let verifiedViewCounts: number[] = [];
  let validationError: string | null = null;

  try {
    let accessToken = verifiedCreator.tiktok_access_token;
    const expiresAt = verifiedCreator.tiktok_token_expires_at
      ? new Date(verifiedCreator.tiktok_token_expires_at).getTime()
      : 0;

    if (expiresAt < Date.now() + 60_000) {
      const refreshed = await refreshTikTokAccessToken(
        verifiedCreator.tiktok_refresh_token,
      );
      accessToken = refreshed.accessToken;
      await db.execute({
        sql: `UPDATE creators
              SET tiktok_access_token = ?, tiktok_refresh_token = ?, tiktok_token_expires_at = ?
              WHERE id = ?`,
        args: [
          refreshed.accessToken,
          refreshed.refreshToken,
          new Date(Date.now() + refreshed.expiresInSeconds * 1000).toISOString(),
          creatorId,
        ],
      });
    }

    const missionRes = await db.execute({
      sql: "SELECT minimum_views, required_sound, minimum_video_seconds, spotify_artist_id FROM missions WHERE id = ? LIMIT 1",
      args: [missionId],
    });
    const missionRow = missionRes.rows[0];

    if (missionRow?.spotify_artist_id) {
      const spotifyActionRes = await db.execute({
        sql: "SELECT id FROM spotify_campaign_actions WHERE mission_id = ? AND creator_id = ? LIMIT 1",
        args: [missionId, creatorId],
      });
      if (spotifyActionRes.rows.length === 0) {
        validationError = "spotify_follow_required";
      }
    }

    const minimumViews = Number(missionRow?.minimum_views ?? 0);
    const minimumVideoSeconds = Number(missionRow?.minimum_video_seconds ?? 0);
    const requiredSoundRaw = missionRow?.required_sound ? String(missionRow.required_sound) : null;
    const requiredSoundKeyword = requiredSoundRaw
      ? extractSoundKeyword(requiredSoundRaw)
      : null;

    if (!validationError) {
      const videoStats = await Promise.all(
        uniqueLinks.map((link) =>
          findTikTokVideoByShareUrl(accessToken, link).catch(() => null),
        ),
      );

      if (videoStats.some((stats) => !stats)) {
        validationError = "tiktok_video_not_found";
      } else if (
        minimumViews > 0 &&
        videoStats.some((stats) => (stats?.viewCount ?? 0) < minimumViews)
      ) {
        validationError = "insufficient_views";
      } else if (
        minimumVideoSeconds > 0 &&
        // duration is official API data, so this is a reliable hard gate.
        videoStats.some((stats) => (stats?.durationSeconds ?? 0) < minimumVideoSeconds)
      ) {
        validationError = "video_too_short";
      } else {
        verifiedViewCounts = videoStats.map((stats) => stats?.viewCount ?? 0);
        if (requiredSoundKeyword) {
          // Caption keyword matching is a heuristic, not real sound-usage data (TikTok's
          // public API doesn't expose it) — flag mismatches for admin review instead of
          // blocking the submission outright, since false negatives are common.
          soundFlags = videoStats.map((stats) =>
            Boolean(
              stats?.description.toLowerCase().includes(requiredSoundKeyword),
            ),
          );
        }
      }
    }
  } catch (error) {
    console.error("TikTok video validation failed:", error);
    validationError = "tiktok_validation_failed";
  }

  if (validationError) {
    redirect(`/submit?error=${validationError}`);
  }

  const needsSoundReview = soundFlags?.some((matched) => !matched) ?? false;

  try {
    const hashtagOk = checked(formData, "hashtagOk") ? 1 : 0;
    const disclosureOk = checked(formData, "disclosureOk") ? 1 : 0;
    const publicVideoOk = checked(formData, "publicVideoOk") ? 1 : 0;
    const formSoundOk = checked(formData, "soundOk");
    const status = needsSoundReview ? "in_review" : "submitted";

    // Insert the batch of submissions and their verified TikTok view metrics
    // atomically so a duplicate link or failure rolls back the entire batch.
    const tx = await db.transaction("write");
    try {
      for (let index = 0; index < uniqueLinks.length; index++) {
        const submissionId = randomUUID();
        const soundOk = (soundFlags ? soundFlags[index] : formSoundOk) ? 1 : 0;
        await tx.execute({
          sql: `INSERT INTO submissions (
                  id, mission_id, creator_id, tiktok_url, status,
                  hashtag_ok, sound_ok, disclosure_ok, deadline_ok, public_video_ok
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          args: [
            submissionId,
            missionId,
            creatorId,
            uniqueLinks[index],
            status,
            hashtagOk,
            soundOk,
            disclosureOk,
            publicVideoOk,
          ],
        });

        if (verifiedViewCounts.length === uniqueLinks.length) {
          await tx.execute({
            sql: "INSERT INTO submission_metrics (id, submission_id, views) VALUES (?, ?, ?)",
            args: [randomUUID(), submissionId, verifiedViewCounts[index] ?? 0],
          });
        }
      }
      await tx.commit();
    } catch (txError) {
      try {
        await tx.rollback();
      } catch {
        // Preserve original error
      }
      throw txError;
    } finally {
      tx.close();
    }

    revalidatePath("/");
    revalidatePath("/dashboard/creator");
    revalidatePath("/admin/submissions");
  } catch (error) {
    writeErrorRedirect("/submit", error);
  }

  redirect(
    needsSoundReview
      ? "/dashboard/creator?success=submitted_for_sound_review"
      : "/dashboard/creator",
  );
}

export async function logOut() {
  await clearAppSession();
  redirect("/");
}

export async function unlinkTikTok() {
  const session = await requireRole("creator");

  try {
    const creatorRes = await db.execute({
      sql: "SELECT id FROM creators WHERE user_id = ? LIMIT 1",
      args: [session.id],
    });
    const creator = creatorRes.rows[0];
    if (!creator) redirect("/creator/profile?error=write_failed");

    await db.execute({
      sql: `UPDATE creators
            SET tiktok_verified_at = NULL,
                tiktok_open_id = NULL,
                tiktok_username = NULL,
                tiktok_avatar_url = NULL,
                tiktok_access_token = NULL,
                tiktok_refresh_token = NULL,
                tiktok_token_expires_at = NULL
            WHERE id = ?`,
      args: [String(creator.id)],
    });
    revalidatePath("/creator/profile");
  } catch (error) {
    writeErrorRedirect("/creator/profile", error);
  }

  redirect("/creator/profile");
}

// The Spotify campaign action: follow the mission's artist on the creator's
// connected Spotify account, then record it so the campaign unlocks. Following
// is a genuine fan action (API-supported, free-tier friendly) — this never
// counts a stream, which Spotify prohibits as artificial/incentivized.
export async function followSpotifyArtistForMission(formData: FormData) {
  const session = await requireRole("creator");
  const missionId = asString(formData, "missionId");
  const backTo = `/campaigns/${missionId}`;

  if (!uuidPattern.test(missionId)) {
    redirect("/campaigns");
  }

  let creator: {
    id: string;
    spotify_access_token: string | null;
    spotify_refresh_token: string | null;
    spotify_token_expires_at: string | null;
  } | null = null;
  let missionArtistId: string | null = null;

  try {
    const [creatorRes, missionRes] = await Promise.all([
      db.execute({
        sql: "SELECT id, spotify_access_token, spotify_refresh_token, spotify_token_expires_at FROM creators WHERE user_id = ? LIMIT 1",
        args: [session.id],
      }),
      db.execute({
        sql: "SELECT id, spotify_artist_id FROM missions WHERE id = ? LIMIT 1",
        args: [missionId],
      }),
    ]);

    const cRow = creatorRes.rows[0];
    if (cRow) {
      creator = {
        id: String(cRow.id),
        spotify_access_token: cRow.spotify_access_token ? String(cRow.spotify_access_token) : null,
        spotify_refresh_token: cRow.spotify_refresh_token ? String(cRow.spotify_refresh_token) : null,
        spotify_token_expires_at: cRow.spotify_token_expires_at ? String(cRow.spotify_token_expires_at) : null,
      };
    }
    const mRow = missionRes.rows[0];
    missionArtistId = mRow?.spotify_artist_id ? String(mRow.spotify_artist_id) : null;
  } catch (error) {
    writeErrorRedirect(backTo, error);
  }

  if (!missionArtistId) {
    redirect(`${backTo}?error=spotify_no_action`);
  }
  if (!creator?.spotify_access_token || !creator.spotify_refresh_token) {
    redirect(`${backTo}?error=spotify_required`);
  }

  try {
    let accessToken = creator.spotify_access_token;
    const expiresAt = creator.spotify_token_expires_at
      ? new Date(creator.spotify_token_expires_at).getTime()
      : 0;

    if (expiresAt < Date.now() + 60_000) {
      const refreshed = await refreshSpotifyAccessToken(creator.spotify_refresh_token);
      accessToken = refreshed.accessToken;
      await db.execute({
        sql: `UPDATE creators
              SET spotify_access_token = ?, spotify_refresh_token = ?, spotify_token_expires_at = ?
              WHERE id = ?`,
        args: [
          refreshed.accessToken,
          refreshed.refreshToken,
          new Date(Date.now() + refreshed.expiresInSeconds * 1000).toISOString(),
          creator.id,
        ],
      });
    }

    await followArtist(accessToken, missionArtistId);

    // Idempotent: unique (mission_id, creator_id) means re-following is a no-op.
    await db.execute({
      sql: `INSERT INTO spotify_campaign_actions (
              id, mission_id, creator_id, action_type, spotify_artist_id, completed_at
            ) VALUES (?, ?, ?, 'follow_artist', ?, ?)
            ON CONFLICT(mission_id, creator_id) DO UPDATE SET
              action_type = excluded.action_type,
              spotify_artist_id = excluded.spotify_artist_id,
              completed_at = excluded.completed_at`,
      args: [randomUUID(), missionId, creator.id, missionArtistId, new Date().toISOString()],
    });

    revalidatePath(backTo);
  } catch (error) {
    console.error("Spotify follow action failed:", error);
    redirect(`${backTo}?error=spotify_follow_failed`);
  }

  redirect(`${backTo}?success=spotify_followed`);
}

export async function unlinkSpotify() {
  const session = await requireRole("creator");

  try {
    const creatorRes = await db.execute({
      sql: "SELECT id FROM creators WHERE user_id = ? LIMIT 1",
      args: [session.id],
    });
    const creator = creatorRes.rows[0];
    if (!creator) redirect("/creator/profile?error=write_failed");

    await db.execute({
      sql: `UPDATE creators
            SET spotify_user_id = NULL,
                spotify_display_name = NULL,
                spotify_access_token = NULL,
                spotify_refresh_token = NULL,
                spotify_token_expires_at = NULL,
                spotify_connected_at = NULL
            WHERE id = ?`,
      args: [String(creator.id)],
    });
    revalidatePath("/creator/profile");
  } catch (error) {
    writeErrorRedirect("/creator/profile", error);
  }

  redirect("/creator/profile");
}

export async function savePayoutProfile(formData: FormData) {
  const session = await requireRole("creator");
  const accountName = asString(formData, "accountName");

  if (!accountName) {
    redirect("/creator/profile?error=account_unresolved");
  }

  try {
    const creatorId = await ensureTemporaryCreatorForUser(
      session.id,
      session.email,
    );

    await db.execute({
      sql: `INSERT INTO creator_payout_profiles (
              id, creator_id, bank_name, bank_code, account_number, account_name
            ) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(creator_id) DO UPDATE SET
              bank_name = excluded.bank_name,
              bank_code = excluded.bank_code,
              account_number = excluded.account_number,
              account_name = excluded.account_name`,
      args: [
        randomUUID(),
        creatorId,
        asString(formData, "bankName"),
        asString(formData, "bankCode") || null,
        asString(formData, "accountNumber"),
        accountName,
      ],
    });

    revalidatePath("/creator/profile");
    revalidatePath("/creator/wallet");
  } catch (error) {
    if (error instanceof Error && error.message === "tiktok_profile_required") {
      redirect("/creator/profile?error=tiktok_profile_required");
    }
    writeErrorRedirect("/creator/profile", error);
  }

  redirect("/creator/profile");
}

const MIN_WITHDRAWAL_CENTS = 200000; // ₦2,000

export async function requestWithdrawal() {
  const session = await requireRole("creator");

  let errorCode: string | null = null;
  try {
    const creatorRes = await db.execute({
      sql: "SELECT id FROM creators WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
      args: [session.id],
    });
    const creatorRow = creatorRes.rows[0];
    const creatorId = creatorRow ? String(creatorRow.id) : null;

    if (!creatorId) {
      errorCode = "withdrawal_no_bank";
    } else {
      const profileRes = await db.execute({
        sql: "SELECT bank_name, bank_code, account_number, account_name FROM creator_payout_profiles WHERE creator_id = ? LIMIT 1",
        args: [creatorId],
      });
      const profile = profileRes.rows[0];

      if (!profile) {
        errorCode = "withdrawal_no_bank";
      } else if (!profile.bank_code) {
        // Profile saved before bank_code was added — creator must re-save.
        errorCode = "withdrawal_no_bank_code";
      } else {
        // Atomically check no pending withdrawal exists, verify the minimum
        // balance, and transition available -> pending inside a libSQL write
        // transaction so concurrent clicks cannot initiate duplicate transfers.
        const transferReference = `wd_${creatorId.slice(0, 8)}_${Date.now()}`;
        let available: number | null = null;
        try {
          available = await claimCreatorWithdrawal({
            creatorId,
            minCents: MIN_WITHDRAWAL_CENTS,
            reference: transferReference,
          });
        } catch (claimError) {
          if (
            claimError instanceof TransactionError &&
            (claimError.code === "withdrawal_pending" ||
              claimError.code === "withdrawal_min_balance")
          ) {
            errorCode = claimError.code;
          } else {
            throw claimError;
          }
        }

        if (available !== null) {
          try {
            const { createPaystackTransferRecipient, initiatePaystackTransfer } = await import("@/lib/paystack");
            const recipientCode = await createPaystackTransferRecipient({
              name: String(profile.account_name),
              accountNumber: String(profile.account_number),
              bankCode: String(profile.bank_code),
            });
            await initiatePaystackTransfer({
              amountCents: available,
              recipientCode,
              reason: "VoiceRank creator reward",
              reference: transferReference,
            });
            // Transfer queued — mark as paid (Paystack webhooks on
            // transfer.failed / transfer.reversed will revert by reference if
            // the bank settlement later fails).
            await db.execute({
              sql: "UPDATE wallet_transactions SET status = 'paid' WHERE creator_id = ? AND paystack_transfer_reference = ? AND status = 'pending'",
              args: [creatorId, transferReference],
            });
          } catch (transferError) {
            // Paystack failed — revert only this reference back to available.
            console.error("Paystack transfer failed:", transferError);
            await db.execute({
              sql: "UPDATE wallet_transactions SET status = 'available', paystack_transfer_reference = NULL WHERE creator_id = ? AND paystack_transfer_reference = ? AND status = 'pending'",
              args: [creatorId, transferReference],
            });
            errorCode = "transfer_failed";
          }

          revalidatePath("/creator/wallet");
          revalidatePath("/admin/wallet");
        }
      }
    }
  } catch (error) {
    writeErrorRedirect("/creator/wallet", error);
  }

  if (errorCode) {
    redirect(`/creator/wallet?error=${errorCode}`);
  }
  redirect("/creator/wallet?success=withdrawal_sent");
}

export async function markWithdrawalPaid(formData: FormData) {
  await requireRole("admin");
  const creatorId = asString(formData, "creatorId");

  try {
    await db.execute({
      sql: "UPDATE wallet_transactions SET status = 'paid' WHERE creator_id = ? AND status = 'pending'",
      args: [creatorId],
    });

    revalidatePath("/admin/wallet");
    revalidatePath("/creator/wallet");
  } catch (error) {
    writeErrorRedirect("/admin/wallet", error);
  }

  redirect("/admin/wallet");
}

export async function saveIdentityVerification(formData: FormData) {
  const session = await requireRole("creator");

  try {
    const creatorId = await ensureTemporaryCreatorForUser(
      session.id,
      session.email,
    );

    await db.execute({
      sql: `INSERT INTO creator_identity_verifications (
              id, creator_id, legal_name, nin, status
            ) VALUES (?, ?, ?, ?, 'pending')
            ON CONFLICT(creator_id) DO UPDATE SET
              legal_name = excluded.legal_name,
              nin = excluded.nin,
              status = 'pending'`,
      args: [randomUUID(), creatorId, asString(formData, "legalName"), asString(formData, "nin")],
    });

    revalidatePath("/creator/profile");
    revalidatePath("/creator/wallet");
  } catch (error) {
    writeErrorRedirect("/creator/profile", error);
  }

  redirect("/creator/profile?success=nin_submitted");
}

const APPROVE_MISSION_ERROR_CODES: Record<string, string> = {
  mission_rejected: "mission_rejected",
  insufficient_funds: "campaign_funding_failed",
  mission_not_found: "write_failed",
};

export async function approveMission(formData: FormData) {
  await requireRole("admin");
  const missionId = asString(formData, "missionId");

  // The balance check, wallet debit, and mission status flip all happen inside
  // a single libSQL write transaction (approveMissionTransaction) so they're
  // atomic and concurrent approvals of a brand's missions serialize instead of
  // reading a stale balance.
  let errorCode: string | null = null;
  try {
    await approveMissionTransaction(missionId);
    revalidatePath("/");
    revalidatePath("/campaigns");
    revalidatePath("/creator/missions");
    revalidatePath("/admin/campaigns");
    revalidatePath("/internal/ops/submissions");
    revalidatePath(`/admin/campaigns/${missionId}`);
    revalidatePath(`/internal/ops/missions/${missionId}`);
  } catch (error) {
    if (error instanceof TransactionError && error.code in APPROVE_MISSION_ERROR_CODES) {
      errorCode = APPROVE_MISSION_ERROR_CODES[error.code];
    } else {
      writeErrorRedirect(`/admin/campaigns/${missionId}`, error);
    }
  }

  if (errorCode) {
    redirect(`/admin/campaigns/${missionId}?error=${errorCode}`);
  }

  redirect(`/admin/campaigns/${missionId}`);
}

export async function rejectMission(formData: FormData) {
  await requireRole("admin");
  const missionId = asString(formData, "missionId");
  const reason = asString(formData, "reason").trim();

  if (!reason) {
    redirect(`/admin/campaigns/${missionId}?error=rejection_reason_required`);
  }

  try {
    await db.execute({
      sql: "UPDATE missions SET status = 'rejected', rejection_reason = ?, rejected_at = ? WHERE id = ?",
      args: [reason, new Date().toISOString(), missionId],
    });
    revalidatePath("/");
    revalidatePath("/campaigns");
    revalidatePath("/creator/missions");
    revalidatePath("/admin/campaigns");
    revalidatePath("/brand/missions");
    revalidatePath(`/admin/campaigns/${missionId}`);
    revalidatePath(`/internal/ops/missions/${missionId}`);
  } catch (error) {
    writeErrorRedirect(`/admin/campaigns/${missionId}`, error);
  }

  redirect(`/admin/campaigns/${missionId}`);
}

const CLOSE_MISSION_ERROR_CODES: Record<string, string> = {
  mission_not_found: "write_failed",
  mission_not_live: "mission_not_live",
};

export async function closeMission(formData: FormData) {
  await requireRole("admin");
  const missionId = asString(formData, "missionId");

  let errorCode: string | null = null;
  try {
    await closeMissionTransaction(missionId);
    revalidatePath("/");
    revalidatePath("/campaigns");
    revalidatePath("/creator/missions");
    revalidatePath("/admin/campaigns");
    revalidatePath("/brand/missions");
    revalidatePath("/brand/wallet");
    revalidatePath(`/admin/campaigns/${missionId}`);
    revalidatePath(`/internal/ops/missions/${missionId}`);
  } catch (error) {
    if (error instanceof TransactionError && error.code in CLOSE_MISSION_ERROR_CODES) {
      errorCode = CLOSE_MISSION_ERROR_CODES[error.code];
    } else {
      writeErrorRedirect(`/admin/campaigns/${missionId}`, error);
    }
  }

  if (errorCode) {
    redirect(`/admin/campaigns/${missionId}?error=${errorCode}`);
  }

  redirect(`/admin/campaigns/${missionId}?success=mission_closed`);
}

export async function reviewSubmission(formData: FormData) {
  const session = await requireRole("admin");
  const submissionId = asString(formData, "submissionId");
  const decision = asString(formData, "decision");
  const reason = asString(formData, "reason");

  // The payout is NOT set by the admin — it's the campaign's
  // payout_per_3_submissions_cents that the brand chose, credited
  // automatically each time the creator reaches a complete group of 3 approved
  // submissions for that campaign (capped at the funded reward pool). The admin
  // only approves / requests a fix / rejects. All of that — status, review
  // record, and the batch payout — happens atomically inside the
  // review_submission function (see database/add-batch-payout-review.sql).
  const REVIEW_SUBMISSION_ERROR_CODES: Record<string, string> = {
    submission_not_found: "write_failed",
  };

  let errorCode: string | null = null;
  try {
    // Re-resolve the reviewer from the session email rather than trusting the
    // session's user id directly: a session can outlive its users row (e.g. the
    // account was deleted/rewiped), which would make reviewer_user_id violate a
    // foreign key and surface as a generic "database write failed".
    const reviewer = await ensureUser(session.email, session.role);
    await reviewSubmissionTransaction({
      submissionId,
      decision,
      reason,
      reviewerUserId: reviewer.id,
    });

    revalidatePath("/admin/submissions");
    revalidatePath(`/admin/submissions/${submissionId}`);
    revalidatePath("/dashboard/creator");
    revalidatePath("/creator/profile");
    revalidatePath("/creator/wallet");
    revalidatePath(`/submissions/${submissionId}`);
  } catch (error) {
    if (error instanceof TransactionError && error.code in REVIEW_SUBMISSION_ERROR_CODES) {
      errorCode = REVIEW_SUBMISSION_ERROR_CODES[error.code];
    } else {
      writeErrorRedirect(`/admin/submissions/${submissionId}`, error);
    }
  }

  if (errorCode) {
    redirect(`/admin/submissions/${submissionId}?error=${errorCode}`);
  }

  // Back to the queue after a successful review.
  redirect("/admin/submissions");
}
