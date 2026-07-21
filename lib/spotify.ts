import "server-only";
import crypto from "node:crypto";

const AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API_BASE = "https://api.spotify.com/v1";

// Only the scopes the feature actually needs: read the user's identity (to store
// who connected) and read/modify their followed artists (the campaign action).
// We deliberately do NOT request playback scopes — track playback on the site is
// discovery only, never a counted stream (Spotify prohibits incentivized/
// artificial streaming). See memory: spotify-feature-direction.
const SCOPES = "user-read-private user-follow-read user-follow-modify";

export type SpotifyTokenSet = {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
};

export type SpotifyUserInfo = {
  spotifyUserId: string;
  displayName: string;
};

export type SpotifyTrackInfo = {
  trackId: string;
  trackName: string;
  artistId: string;
  artistName: string;
};

function base64url(input: Buffer) {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createPkcePair() {
  const codeVerifier = base64url(crypto.randomBytes(32));
  const codeChallenge = base64url(crypto.createHash("sha256").update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

export function createState() {
  return base64url(crypto.randomBytes(16));
}

export function buildAuthorizeUrl(params: { state: string; codeChallenge: string; redirectUri: string }) {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  if (!clientId) throw new Error("SPOTIFY_CLIENT_ID is not configured.");

  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", params.codeChallenge);
  return url.toString();
}

export async function exchangeCodeForAccessToken(params: {
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<SpotifyTokenSet> {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  if (!clientId) throw new Error("SPOTIFY_CLIENT_ID is not configured.");

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    }),
  });

  const data = await response.json();
  if (!response.ok || data.error) {
    throw new Error(data.error_description || data.error || "Spotify token exchange failed.");
  }

  return {
    accessToken: data.access_token as string,
    refreshToken: data.refresh_token as string,
    expiresInSeconds: data.expires_in as number,
  };
}

export async function refreshSpotifyAccessToken(refreshToken: string): Promise<SpotifyTokenSet> {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  if (!clientId) throw new Error("SPOTIFY_CLIENT_ID is not configured.");

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  const data = await response.json();
  if (!response.ok || data.error) {
    throw new Error(data.error_description || data.error || "Spotify token refresh failed.");
  }

  return {
    accessToken: data.access_token as string,
    // Spotify does not always return a new refresh token on refresh — reuse the
    // existing one when it's omitted.
    refreshToken: (data.refresh_token as string) || refreshToken,
    expiresInSeconds: data.expires_in as number,
  };
}

export async function fetchSpotifyUserInfo(accessToken: string): Promise<SpotifyUserInfo> {
  const response = await fetch(`${API_BASE}/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || "Unable to fetch Spotify profile.");
  }
  return {
    spotifyUserId: data.id,
    displayName: data.display_name || data.id,
  };
}

// Accepts an open.spotify.com/track/... URL or a spotify:track:... URI and
// returns the bare track id, or null if it isn't a Spotify track reference.
export function extractSpotifyTrackId(value: string): string | null {
  const trimmed = value.trim();
  const uriMatch = trimmed.match(/^spotify:track:([A-Za-z0-9]+)$/);
  if (uriMatch) return uriMatch[1];
  try {
    const url = new URL(trimmed);
    if (!url.hostname.endsWith("spotify.com")) return null;
    const match = url.pathname.match(/\/track\/([A-Za-z0-9]+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function isSpotifyTrackUrl(value: string): boolean {
  return extractSpotifyTrackId(value) !== null;
}

// Resolves a track id to its name + primary artist. Uses the client-credentials
// flow (app token) so it works during mission creation without a user session.
export async function fetchSpotifyTrackInfo(trackId: string): Promise<SpotifyTrackInfo> {
  const accessToken = await getAppAccessToken();
  const response = await fetch(`${API_BASE}/tracks/${trackId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || "Unable to fetch Spotify track.");
  }
  const primaryArtist = data.artists?.[0];
  if (!primaryArtist) throw new Error("Spotify track has no artist.");
  return {
    trackId: data.id,
    trackName: data.name,
    artistId: primaryArtist.id,
    artistName: primaryArtist.name,
  };
}

// App-level token (client credentials) for public reads like track metadata.
// Not tied to any user; cannot follow/save on a user's behalf.
async function getAppAccessToken(): Promise<string> {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are required for track lookups.");
  }
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams({ grant_type: "client_credentials" }),
  });
  const data = await response.json();
  if (!response.ok || data.error) {
    throw new Error(data.error_description || data.error || "Spotify app token request failed.");
  }
  return data.access_token as string;
}

export async function isFollowingArtist(accessToken: string, artistId: string): Promise<boolean> {
  const url = new URL(`${API_BASE}/me/following/contains`);
  url.searchParams.set("type", "artist");
  url.searchParams.set("ids", artistId);
  const response = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error?.message || "Unable to check Spotify follow status.");
  }
  const result = (await response.json()) as boolean[];
  return Array.isArray(result) && result[0] === true;
}

export async function followArtist(accessToken: string, artistId: string): Promise<void> {
  const url = new URL(`${API_BASE}/me/following`);
  url.searchParams.set("type", "artist");
  url.searchParams.set("ids", artistId);
  const response = await fetch(url.toString(), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  });
  // Spotify returns 204 No Content on success.
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error?.message || "Unable to follow the artist on Spotify.");
  }
}
