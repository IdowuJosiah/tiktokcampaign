import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getAppSession } from "@/lib/auth";
import { getAppOrigin, getAppUrl } from "@/lib/origin";
import { buildAuthorizeUrl, createPkcePair, createState } from "@/lib/spotify";

export async function GET(request: NextRequest) {
  const session = await getAppSession();

  if (!session || session.role !== "creator") {
    return NextResponse.redirect(getAppUrl("/login?error=creator_required", request.url));
  }

  const origin = getAppOrigin(new URL(request.url).origin);
  const redirectUri = `${origin}/api/spotify/callback`;
  const { codeVerifier, codeChallenge } = createPkcePair();
  const state = createState();

  let authorizeUrl: string;
  try {
    authorizeUrl = buildAuthorizeUrl({ state, codeChallenge, redirectUri });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Spotify is not configured.";
    console.error("Spotify connect failed:", message);
    return NextResponse.redirect(getAppUrl("/creator/profile?error=spotify_not_configured", request.url));
  }

  const cookieStore = await cookies();
  const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 10,
  };
  cookieStore.set("spotify_oauth_state", state, cookieOptions);
  cookieStore.set("spotify_oauth_code_verifier", codeVerifier, cookieOptions);

  return NextResponse.redirect(authorizeUrl);
}
