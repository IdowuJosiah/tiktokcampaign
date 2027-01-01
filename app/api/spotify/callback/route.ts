import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getAppSession } from "@/lib/auth";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getAppOrigin } from "@/lib/origin";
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
    return NextResponse.redirect(new URL(errorDest, request.url));
  }

  if (!code || !state || !expectedState || !codeVerifier || state !== expectedState) {
    return NextResponse.redirect(new URL(errorDest, request.url));
  }

  const session = await getAppSession();
  if (!session || session.role !== "creator") {
    return NextResponse.redirect(new URL("/login?error=creator_required", request.url));
  }

  const origin = getAppOrigin(url.origin);
  const redirectUri = `${origin}/api/spotify/callback`;

  try {
    const tokens = await exchangeCodeForAccessToken({ code, redirectUri, codeVerifier });
    const profile = await fetchSpotifyUserInfo(tokens.accessToken);
    const supabase = createServerSupabaseClient();

    // Spotify connects onto the existing creator record; a creator must link
    // TikTok first (that's what creates the row), so if there's no row here the
    // creator hasn't finished the primary onboarding step.
    const { data: existingCreator, error: findError } = await supabase
      .from("creators")
      .select("id")
      .eq("user_id", session.id)
      .maybeSingle();

    if (findError) throw findError;
    if (!existingCreator) {
      return NextResponse.redirect(
        new URL("/creator/profile?error=spotify_needs_tiktok_first", request.url),
      );
    }

    const { error } = await supabase
      .from("creators")
      .update({
        spotify_user_id: profile.spotifyUserId,
        spotify_display_name: profile.displayName,
        spotify_access_token: tokens.accessToken,
        spotify_refresh_token: tokens.refreshToken,
        spotify_token_expires_at: new Date(Date.now() + tokens.expiresInSeconds * 1000).toISOString(),
        spotify_connected_at: new Date().toISOString(),
      })
      .eq("id", existingCreator.id);
    if (error) throw error;

    return NextResponse.redirect(new URL("/creator/profile?success=spotify_connected", request.url));
  } catch (error) {
    const message = error instanceof Error ? error.message : JSON.stringify(error);
    console.error("Spotify callback failed:", message, error);
    return NextResponse.redirect(new URL(errorDest, request.url));
  }
}
