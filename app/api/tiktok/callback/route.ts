import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getAppSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { getAppOrigin, getAppUrl } from "@/lib/origin";
import { exchangeCodeForAccessToken, fetchTikTokUserInfo } from "@/lib/tiktok";

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const providerError = url.searchParams.get("error");

  const cookieStore = await cookies();
  const expectedState = cookieStore.get("tiktok_oauth_state")?.value;
  const codeVerifier = cookieStore.get("tiktok_oauth_code_verifier")?.value;
  cookieStore.delete("tiktok_oauth_state");
  cookieStore.delete("tiktok_oauth_code_verifier");

  const errorDest = "/creator/profile?error=tiktok_oauth_failed";

  if (providerError) {
    console.error("TikTok OAuth provider error:", providerError);
    return NextResponse.redirect(getAppUrl(errorDest, request.url));
  }

  if (!code || !state || !expectedState || !codeVerifier || state !== expectedState) {
    return NextResponse.redirect(getAppUrl(errorDest, request.url));
  }

  const session = await getAppSession();
  if (!session || session.role !== "creator") {
    return NextResponse.redirect(getAppUrl("/login?error=creator_required", request.url));
  }

  const origin = getAppOrigin(url.origin);
  const redirectUri = `${origin}/api/tiktok/callback`;

  try {
    const tokens = await exchangeCodeForAccessToken({ code, redirectUri, codeVerifier });
    const profile = await fetchTikTokUserInfo(tokens.accessToken);

    const existingRes = await db.execute({
      sql: "SELECT id FROM creators WHERE user_id = ? LIMIT 1",
      args: [session.id],
    });
    const existingCreator = existingRes.rows[0];

    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + tokens.expiresInSeconds * 1000).toISOString();

    if (existingCreator) {
      await db.execute({
        sql: `UPDATE creators
              SET tiktok_handle = ?,
                  tiktok_open_id = ?,
                  tiktok_username = ?,
                  tiktok_avatar_url = ?,
                  tiktok_verified_at = ?,
                  tiktok_access_token = ?,
                  tiktok_refresh_token = ?,
                  tiktok_token_expires_at = ?
              WHERE id = ?`,
        args: [
          `@${profile.username}`,
          profile.openId,
          profile.username,
          profile.avatarUrl,
          nowIso,
          tokens.accessToken,
          tokens.refreshToken,
          expiresIso,
          String(existingCreator.id),
        ],
      });
    } else {
      await db.execute({
        sql: `INSERT INTO creators (
                id, user_id, display_name, country, tiktok_handle,
                tiktok_open_id, tiktok_username, tiktok_avatar_url,
                tiktok_verified_at, tiktok_access_token, tiktok_refresh_token,
                tiktok_token_expires_at
              ) VALUES (?, ?, ?, 'NG', ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          randomUUID(),
          session.id,
          profile.displayName || profile.username,
          `@${profile.username}`,
          profile.openId,
          profile.username,
          profile.avatarUrl,
          nowIso,
          tokens.accessToken,
          tokens.refreshToken,
          expiresIso,
        ],
      });
    }

    return NextResponse.redirect(getAppUrl("/creator/profile?success=tiktok_verified", request.url));
  } catch (error) {
    const message = error instanceof Error ? error.message : JSON.stringify(error);
    console.error("TikTok callback failed:", message, error);
    return NextResponse.redirect(getAppUrl(errorDest, request.url));
  }
}
