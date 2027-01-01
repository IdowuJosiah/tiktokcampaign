import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/app/components/AppShell";
import { FormStatus } from "@/app/components/FormStatus";
import { followSpotifyArtistForMission } from "@/app/actions";
import { getAppSession } from "@/lib/auth";
import { findMission, getCreatorSpotifyMissionState } from "@/lib/repository";

export default async function CampaignBriefPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; success?: string }>;
}) {
  const { id } = await params;
  const { error, success } = await searchParams;
  const [session, campaign] = await Promise.all([getAppSession(), findMission(id)]);

  if (!campaign || campaign.status !== "Live") {
    notFound();
  }

  const spotifyState =
    session?.role === "creator" && campaign.spotifyArtistId
      ? await getCreatorSpotifyMissionState(session.id, id)
      : null;

  return (
    <AppShell>
      <div style={{ maxWidth: 920 }}>
        {/* Back */}
        <Link href="/campaigns" style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "var(--muted)", fontSize: 14, textDecoration: "none", marginBottom: 20 }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
          Back to campaigns
        </Link>

        {/* Header */}
        <div style={{ display: "flex", gap: 18, alignItems: "flex-start", marginBottom: 8 }}>
          <div style={{ width: 72, height: 72, flexShrink: 0, borderRadius: 16, background: "rgba(0,217,163,0.1)", border: "1px solid rgba(0,217,163,0.3)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#00d9a3" strokeWidth="1.6"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <h1 style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: 28, margin: 0 }}>{campaign.title}</h1>
                <div style={{ color: "var(--muted)", fontSize: 15, marginTop: 5 }}>{campaign.brand}</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 34, fontWeight: 700, color: "#00d9a3", lineHeight: 1 }}>{campaign.payoutPerThreeSubmissions}</div>
                <div style={{ color: "var(--muted)", fontSize: 13 }}>per 3 qualifying submissions{campaign.payoutTiers && campaign.payoutTiers.length > 1 ? " (tiered)" : ""}</div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 20, marginTop: 14, color: "var(--muted)", fontSize: 14, flexWrap: "wrap" }}>
              {campaign.deadline && (
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
                  Deadline: {campaign.deadline}
                </span>
              )}
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" strokeWidth="2"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
                {campaign.viewsPerSubmission} views required
              </span>
              {campaign.minFollowerCount ? (
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                  {campaign.minFollowerCount.toLocaleString()} followers required
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* What to make */}
        <div style={{ background: "rgba(0,217,163,0.06)", border: "1px solid rgba(0,217,163,0.25)", borderRadius: 14, padding: "20px 22px", marginTop: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: "#00d9a3", letterSpacing: ".5px", textTransform: "uppercase", marginBottom: 8 }}>What to make</div>
          <p style={{ fontSize: 16, color: "var(--foreground)", margin: 0, lineHeight: 1.5 }}>{campaign.brief}</p>
        </div>

        {/* Payout tiers */}
        {campaign.payoutTiers && campaign.payoutTiers.length > 1 && (
          <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 20, marginTop: 18 }}>
            <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 14, display: "flex", alignItems: "center", gap: 8 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#00d9a3" strokeWidth="2"><line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/></svg>
              Payout tiers
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0, fontSize: 13 }}>
              <div style={{ fontWeight: 600, color: "var(--muted)", paddingBottom: 8, borderBottom: "1px solid var(--line)" }}>Min views per video</div>
              <div style={{ fontWeight: 600, color: "var(--muted)", paddingBottom: 8, borderBottom: "1px solid var(--line)", paddingLeft: 16 }}>Payout per 3 submissions</div>
              {campaign.payoutTiers.map((tier) => (
                <>
                  <div key={`v-${tier.minViews}`} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)", color: "var(--foreground)" }}>{tier.minViews.toLocaleString()} views</div>
                  <div key={`p-${tier.minViews}`} style={{ padding: "10px 0 10px 16px", borderBottom: "1px solid var(--line)", fontWeight: 700, color: "#00d9a3" }}>{tier.payout}</div>
                </>
              ))}
            </div>
          </div>
        )}

        {/* Sound + Hashtags */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18, marginTop: 18 }}>
          {campaign.requiredSound && (
            <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 20 }}>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 14, display: "flex", alignItems: "center", gap: 8 }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#00d9a3" strokeWidth="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                Required sound
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, background: "var(--soft)", border: "1px solid var(--line)", borderRadius: 10, padding: 12 }}>
                <div style={{ width: 40, height: 40, borderRadius: 8, background: "rgba(0,217,163,0.12)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#00d9a3" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14, color: "var(--foreground)" }}>{campaign.requiredSound}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>Official sound</div>
                </div>
              </div>
            </div>
          )}

          {campaign.requiredHashtag && (
            <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 20 }}>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 14, display: "flex", alignItems: "center", gap: 8 }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#00d9a3" strokeWidth="2"><path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/></svg>
                Required hashtags
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {campaign.requiredHashtag.split(/\s+/).map((tag: string) => (
                  <span key={tag} style={{ fontSize: 13, color: "#00d9a3", background: "rgba(0,217,163,0.1)", border: "1px solid rgba(0,217,163,0.3)", borderRadius: 7, padding: "6px 11px" }}>{tag}</span>
                ))}
                <span style={{ fontSize: 13, color: "#00d9a3", background: "rgba(0,217,163,0.1)", border: "1px solid rgba(0,217,163,0.3)", borderRadius: 7, padding: "6px 11px" }}>#Ad</span>
              </div>
              <p style={{ fontSize: 12, color: "var(--muted)", margin: "12px 0 0" }}>#Ad disclosure is mandatory.</p>
            </div>
          )}
        </div>

        {/* Requirements */}
        {campaign.requirements?.length > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18, marginTop: 18 }}>
            <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 20 }}>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12, color: "#00d9a3" }}>✓ Do</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                {campaign.requirements.slice(0, Math.ceil(campaign.requirements.length / 2)).map((req: string) => (
                  <div key={req} style={{ display: "flex", gap: 9, color: "var(--foreground)", fontSize: 14 }}>
                    <span style={{ color: "#00d9a3", flexShrink: 0 }}>✓</span>{req}
                  </div>
                ))}
              </div>
            </div>
            <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 20 }}>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12, color: "#ff6b6b" }}>✕ Don&apos;t</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                <div style={{ display: "flex", gap: 9, color: "var(--foreground)", fontSize: 14 }}><span style={{ color: "#ff6b6b", flexShrink: 0 }}>✕</span>Mention competitor brands</div>
                <div style={{ display: "flex", gap: 9, color: "var(--foreground)", fontSize: 14 }}><span style={{ color: "#ff6b6b", flexShrink: 0 }}>✕</span>Use a different or remixed sound</div>
                <div style={{ display: "flex", gap: 9, color: "var(--foreground)", fontSize: 14 }}><span style={{ color: "#ff6b6b", flexShrink: 0 }}>✕</span>Post before the campaign start date</div>
              </div>
            </div>
          </div>
        )}

        {/* Payout info */}
        <div style={{ display: "flex", alignItems: "center", gap: 14, background: "rgba(255,221,85,0.06)", border: "1px solid rgba(255,221,85,0.25)", borderRadius: 14, padding: "16px 20px", marginTop: 18 }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#e0a800" strokeWidth="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          <div style={{ flex: 1 }}>
            <span style={{ fontSize: 14, color: "var(--foreground)", fontWeight: 700 }}>Earn {campaign.payoutPerThreeSubmissions}</span>
            <span style={{ fontSize: 14, color: "var(--foreground)" }}>{campaign.payoutTiers && campaign.payoutTiers.length > 1 ? " per 3 approved submissions, depending on your view count." : " per 3 approved submissions in this campaign."}</span>
          </div>
        </div>

        {/* Spotify follow-the-artist action */}
        {campaign.spotifyArtistId && (
          <div style={{ background: "var(--panel)", border: "1px solid rgba(29,185,84,0.35)", borderRadius: 14, padding: 20, marginTop: 18 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="#1db954" aria-hidden><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.586 14.424a.623.623 0 0 1-.857.207c-2.348-1.435-5.304-1.76-8.785-.964a.623.623 0 0 1-.277-1.215c3.809-.87 7.077-.496 9.712 1.115a.623.623 0 0 1 .207.857zm1.223-2.722a.78.78 0 0 1-1.072.257c-2.687-1.652-6.785-2.131-9.965-1.166a.78.78 0 1 1-.452-1.492c3.632-1.102 8.147-.568 11.232 1.328a.78.78 0 0 1 .257 1.073zm.105-2.835c-3.223-1.914-8.54-2.09-11.618-1.156a.935.935 0 1 1-.542-1.79c3.532-1.072 9.404-.865 13.115 1.337a.936.936 0 0 1-.955 1.609z"/></svg>
              <div style={{ fontSize: 14, fontWeight: 700 }}>Follow the artist on Spotify</div>
            </div>
            <p style={{ fontSize: 13, color: "var(--muted)", margin: "0 0 14px", lineHeight: 1.5 }}>
              This campaign asks you to follow <strong style={{ color: "var(--foreground)" }}>{campaign.spotifyArtistName ?? "the artist"}</strong>
              {campaign.spotifyTrackName ? <> — the artist behind <strong style={{ color: "var(--foreground)" }}>{campaign.spotifyTrackName}</strong></> : null}. Have a listen below, then follow to unlock the campaign.
            </p>

            {campaign.spotifyTrackId && (
              <iframe
                title="Spotify track preview"
                src={`https://open.spotify.com/embed/track/${campaign.spotifyTrackId}`}
                width="100%"
                height="152"
                frameBorder="0"
                allow="encrypted-media"
                loading="lazy"
                style={{ borderRadius: 12, marginBottom: 14, border: "none", display: "block" }}
              />
            )}

            {session?.role === "creator" ? (
              spotifyState?.followed ? (
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, height: 44, padding: "0 18px", fontSize: 14, fontWeight: 700, color: "#1db954", background: "rgba(29,185,84,0.1)", border: "1px solid rgba(29,185,84,0.3)", borderRadius: 10 }}>
                  ✓ You&apos;re following {campaign.spotifyArtistName ?? "this artist"}
                </div>
              ) : spotifyState?.connected ? (
                <form action={followSpotifyArtistForMission}>
                  <input type="hidden" name="missionId" value={campaign.id} />
                  <button type="submit" style={{ height: 44, padding: "0 22px", fontFamily: "inherit", fontSize: 14, fontWeight: 700, color: "#fff", background: "#1db954", border: "none", borderRadius: 10, cursor: "pointer" }}>
                    Follow {campaign.spotifyArtistName ?? "artist"} on Spotify
                  </button>
                </form>
              ) : (
                <a href="/api/spotify/connect" style={{ display: "inline-flex", alignItems: "center", height: 44, padding: "0 22px", fontFamily: "inherit", fontSize: 14, fontWeight: 700, color: "#fff", background: "#1db954", border: "none", borderRadius: 10, textDecoration: "none" }}>
                  Connect Spotify to follow
                </a>
              )
            ) : (
              <p style={{ fontSize: 13, color: "var(--muted)", margin: 0 }}>Sign in as a creator to complete this action.</p>
            )}
          </div>
        )}

        {(error || success) && (
          <div style={{ marginTop: 18 }}>
            <FormStatus error={error} success={success} />
          </div>
        )}

        {/* Actions */}
        <div style={{ display: "flex", gap: 14, marginTop: 26 }}>
          {session?.role === "creator" && (
            <Link href="/creator/submit" style={{ height: 48, padding: "0 28px", fontFamily: "inherit", fontSize: 15, fontWeight: 700, color: "#000", background: "#00d9a3", border: "none", borderRadius: 10, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 10, textDecoration: "none" }}>
              Submit a video →
            </Link>
          )}
          {!session && (
            <Link href="/signup" style={{ height: 48, padding: "0 28px", fontFamily: "inherit", fontSize: 15, fontWeight: 700, color: "#000", background: "#00d9a3", border: "none", borderRadius: 10, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 10, textDecoration: "none" }}>
              Get started →
            </Link>
          )}
        </div>
      </div>
    </AppShell>
  );
}
