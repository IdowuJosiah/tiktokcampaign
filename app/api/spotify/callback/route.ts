import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getAppSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { getAppOrigin, getAppUrl } from "@/lib/origin";
import { exchangeCodeForAccessToken, fetchSpotifyUserInfo } from "@/lib/spotify";

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const providerError = url.searchParams.get("error");

  const cookieStore = await cookies();
  const expectedState = cookieStore.get("spotify_oauth_state")?.value;
  const codeVerifier = cookieStore.get("spotify_oauth_code_verifier")?.value;
  cookieStore.delete("spotify_oauth_state");
  cookieStore.delete("spotify_oauth_code_verifier");

  const errorDest = "/creator/profile?error=spotify_oauth_failed";

  if (providerError) {
    console.error("Spotify OAuth provider error:", providerError);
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
  const redirectUri = `${origin}/api/spotify/callback`;

  try {
    const tokens = await exchangeCodeForAccessToken({ code, redirectUri, codeVerifier });
    const profile = await fetchSpotifyUserInfo(tokens.accessToken);

    // Spotify connects onto the existing creator record; a creator must link
    // TikTok first (that's what creates the row), so if there's no row here the
    // creator hasn't finished the primary onboarding step.
    const existingRes = await db.execute({
      sql: "SELECT id FROM creators WHERE user_id = ? LIMIT 1",
      args: [session.id],
    });
    const existingCreator = existingRes.rows[0];

    if (!existingCreator) {
      return NextResponse.redirect(
        getAppUrl("/creator/profile?error=spotify_needs_tiktok_first", request.url),
      );
    }

    await db.execute({
      sql: `UPDATE creators
            SET spotify_user_id = ?,
                spotify_display_name = ?,
                spotify_access_token = ?,
                spotify_refresh_token = ?,
                spotify_token_expires_at = ?,
                spotify_connected_at = ?
            WHERE id = ?`,
      args: [
        profile.spotifyUserId,
        profile.displayName,
        tokens.accessToken,
        tokens.refreshToken,
        new Date(Date.now() + tokens.expiresInSeconds * 1000).toISOString(),
        new Date().toISOString(),
        String(existingCreator.id),
      ],
    });

    return NextResponse.redirect(getAppUrl("/creator/profile?success=spotify_connected", request.url));
  } catch (error) {
    const message = error instanceof Error ? error.message : JSON.stringify(error);
    console.error("Spotify callback failed:", message, error);
    return NextResponse.redirect(getAppUrl(errorDest, request.url));
  }
}
