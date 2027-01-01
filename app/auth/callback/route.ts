import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import type { UserRole } from "@/lib/domain";
import { setAppSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { exchangeGoogleCodeForTokens, fetchGoogleUserInfo } from "@/lib/google";
import { getAppOrigin, getAppUrl } from "@/lib/origin";

function normalizeRole(role: unknown): UserRole {
  if (role === "admin") return "admin";
  if (role === "brand") return "brand";
  return "creator";
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const msg = error instanceof Error ? error.message : String(error);
  return code.startsWith("SQLITE_CONSTRAINT") || msg.toLowerCase().includes("unique constraint");
}

async function ensureUser(email: string, role: UserRole) {
  const existingRes = await db.execute({
    sql: "SELECT id, role FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1",
    args: [email],
  });
  const existingUser = existingRes.rows[0];
  if (existingUser) {
    return {
      id: String(existingUser.id),
      role: normalizeRole(existingUser.role),
      isNew: false,
    };
  }

  const id = randomUUID();
  try {
    await db.execute({
      sql: "INSERT INTO users (id, email, role) VALUES (?, ?, ?)",
      args: [id, email, role],
    });
    return { id, role, isNew: true };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const racedRes = await db.execute({
        sql: "SELECT id, role FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1",
        args: [email],
      });
      const raced = racedRes.rows[0];
      if (raced) {
        return {
          id: String(raced.id),
          role: normalizeRole(raced.role),
          isNew: false,
        };
      }
    }
    throw error;
  }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const providerError = url.searchParams.get("error") || url.searchParams.get("error_code");
  const providerDescription = url.searchParams.get("error_description");

  const cookieStore = await cookies();
  const expectedState = cookieStore.get("google_oauth_state")?.value;
  const codeVerifier = cookieStore.get("google_oauth_code_verifier")?.value;
  const requestedRole = cookieStore.get("google_oauth_role")?.value;
  const shouldChooseRole = cookieStore.get("google_oauth_choose_role")?.value === "1";

  cookieStore.delete("google_oauth_state");
  cookieStore.delete("google_oauth_code_verifier");
  cookieStore.delete("google_oauth_role");
  cookieStore.delete("google_oauth_choose_role");

  if (providerError) {
    console.error("Google OAuth provider error:", providerError, providerDescription);
    return NextResponse.redirect(getAppUrl("/login?error=oauth_provider_failed", request.url));
  }

  if (!code) {
    return NextResponse.redirect(getAppUrl("/login?error=oauth_missing_code", request.url));
  }

  if (!state || !expectedState || !codeVerifier || state !== expectedState) {
    return NextResponse.redirect(getAppUrl("/login?error=oauth_exchange_failed", request.url));
  }

  const origin = getAppOrigin(url.origin);
  const redirectUri = `${origin}/auth/callback`;

  try {
    const tokens = await exchangeGoogleCodeForTokens({
      code,
      redirectUri,
      codeVerifier,
    });
    const profile = await fetchGoogleUserInfo(tokens.accessToken);
    const email = profile.email;
    if (!email) {
      return NextResponse.redirect(getAppUrl("/login?error=oauth_email_missing", request.url));
    }
    // Accounts are matched by email, so an unverified address must not sign in.
    if (!profile.emailVerified) {
      return NextResponse.redirect(getAppUrl("/login?error=oauth_email_unverified", request.url));
    }

    // The role cookie is client-controlled, so a new account may only ever be a
    // brand or a creator. Admins sign in through /admin/login.
    const initialRole: UserRole = requestedRole === "brand" ? "brand" : "creator";
    const appUser = await ensureUser(email, initialRole);
    await setAppSession({ id: appUser.id, email, role: appUser.role });

    const destination =
      shouldChooseRole && appUser.isNew && appUser.role !== "admin"
        ? "/onboarding/role"
        : appUser.role === "admin"
          ? "/admin"
          : appUser.role === "brand"
            ? "/dashboard/brand"
            : "/creator/profile";

    return NextResponse.redirect(getAppUrl(destination, request.url));
  } catch (error) {
    const message = error instanceof Error ? error.message : "OAuth callback failed.";
    console.error("VoiceRank OAuth callback failed:", message);
    return NextResponse.redirect(getAppUrl("/login?error=oauth_app_user_failed", request.url));
  }
}
