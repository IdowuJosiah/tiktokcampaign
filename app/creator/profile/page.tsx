import { AppShell } from "@/app/components/AppShell";
import { FormStatus } from "@/app/components/FormStatus";
import { PayoutSetupForm } from "@/app/components/profile/PayoutSetupForm";
import { requireRole } from "@/lib/auth";
import { getCreatorPayoutReadiness, getCreatorProfile, listCreatorSubmissions } from "@/lib/repository";
import { SubmissionRow } from "@/app/components/SubmissionRow";
import { unlinkTikTok, unlinkSpotify } from "@/app/actions";

export default async function CreatorProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; success?: string }>;
}) {
  const { error, success } = await searchParams;
  const session = await requireRole("creator");
  const [creator, submissions, payout] = await Promise.all([
    getCreatorProfile(session.id),
    listCreatorSubmissions(session.id),
    getCreatorPayoutReadiness(session.id),
  ]);

  const steps = [
    { label: "TikTok", done: Boolean(creator?.verifiedAt) },
    { label: "Bank", done: Boolean(payout.accountNumber) },
  ];
  const completedSteps = steps.filter((s) => s.done).length;

  return (
    <AppShell>
      <div style={{ marginBottom: 24 }}>
        <h1 style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: 26, margin: 0 }}>Profile &amp; Setup</h1>
        <p style={{ color: "var(--muted)", fontSize: 15, margin: "6px 0 0" }}>Complete your profile to start earning</p>
      </div>

      {/* Setup progress */}
      <div style={{ background: "rgba(0,217,163,0.06)", border: "1px solid rgba(0,217,163,0.2)", borderRadius: 14, padding: "18px 22px", marginBottom: 28, display: "flex", alignItems: "center", gap: 20 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 8 }}>Setup progress — {completedSteps} / {steps.length} complete</div>
          <div style={{ display: "flex", gap: 8 }}>
            {steps.map((step) => (
              <div key={step.label} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: step.done ? "#00d9a3" : "var(--muted)" }}>
                <div style={{ width: 18, height: 18, borderRadius: "50%", background: step.done ? "rgba(0,217,163,0.2)" : "var(--surface)", border: `1px solid ${step.done ? "rgba(0,217,163,0.5)" : "var(--line)"}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11 }}>
                  {step.done ? "✓" : "·"}
                </div>
                {step.label}
              </div>
            ))}
          </div>
        </div>
        <div style={{ height: 6, width: 160, background: "var(--surface)", borderRadius: 99, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${(completedSteps / steps.length) * 100}%`, background: "#00d9a3", borderRadius: 99 }} />
        </div>
      </div>

      <FormStatus error={error} success={success} />

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24, marginBottom: 24 }}>
        {/* TikTok */}
        <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", letterSpacing: ".5px", textTransform: "uppercase", marginBottom: 6 }}>Step 1</div>
          <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 600, margin: "0 0 16px" }}>TikTok Account</h2>
          {creator?.verifiedAt ? (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, background: "rgba(0,217,163,0.06)", border: "1px solid rgba(0,217,163,0.25)", borderRadius: 10, padding: "12px 16px", marginBottom: 16 }}>
                {creator.tiktokAvatarUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={creator.tiktokAvatarUrl} alt="" width={36} height={36} style={{ borderRadius: "50%" }} />
                )}
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{creator.tiktokHandle}</div>
                  <div style={{ fontSize: 12, color: "#00d9a3" }}>✓ Verified via TikTok login</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <a className="ghost-button" href="/api/tiktok/connect" style={{ display: "inline-flex", alignItems: "center", padding: "0 16px", height: 38, fontSize: 14, borderRadius: 8 }}>Reconnect TikTok</a>
                <form action={unlinkTikTok}>
                  <button type="submit" style={{ display: "inline-flex", alignItems: "center", padding: "0 16px", height: 38, fontSize: 14, borderRadius: 8, background: "transparent", border: "1px solid rgba(255,80,80,0.4)", color: "#ff5050", cursor: "pointer", fontFamily: "inherit" }}>Unlink TikTok</button>
                </form>
              </div>
            </div>
          ) : (
            <div>
              <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 16px", lineHeight: 1.5 }}>Connect your TikTok account to verify ownership and unlock campaign submissions.</p>
              <a href="/api/tiktok/connect" style={{ display: "inline-flex", alignItems: "center", height: 44, padding: "0 20px", fontFamily: "inherit", fontSize: 15, fontWeight: 700, color: "#000", background: "#00d9a3", border: "none", borderRadius: 8, textDecoration: "none" }}>Connect TikTok →</a>
            </div>
          )}
        </div>

        {/* Bank */}
        <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", letterSpacing: ".5px", textTransform: "uppercase", marginBottom: 6 }}>Step 2</div>
          <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 600, margin: "0 0 16px" }}>Bank Account</h2>
          <PayoutSetupForm
            defaultAccountName={payout.accountName}
            defaultAccountNumber={payout.accountNumber}
            defaultBankName={payout.bankName}
          />
        </div>
      </div>

      {/* Spotify — optional, only needed for campaigns with a follow-the-artist action */}
      <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 24, marginBottom: 24 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div style={{ width: 44, height: 44, flexShrink: 0, borderRadius: "50%", background: "rgba(29,185,84,0.12)", border: "1px solid rgba(29,185,84,0.35)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="#1db954" aria-hidden><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.586 14.424a.623.623 0 0 1-.857.207c-2.348-1.435-5.304-1.76-8.785-.964a.623.623 0 0 1-.277-1.215c3.809-.87 7.077-.496 9.712 1.115a.623.623 0 0 1 .207.857zm1.223-2.722a.78.78 0 0 1-1.072.257c-2.687-1.652-6.785-2.131-9.965-1.166a.78.78 0 1 1-.452-1.492c3.632-1.102 8.147-.568 11.232 1.328a.78.78 0 0 1 .257 1.073zm.105-2.835c-3.223-1.914-8.54-2.09-11.618-1.156a.935.935 0 1 1-.542-1.79c3.532-1.072 9.404-.865 13.115 1.337a.936.936 0 0 1-.955 1.609z"/></svg>
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)", letterSpacing: ".5px", textTransform: "uppercase" }}>Optional</div>
              <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 18, fontWeight: 600, margin: "2px 0 0" }}>Spotify Account</h2>
              {creator?.spotifyConnected ? (
                <div style={{ fontSize: 13, color: "#1db954", marginTop: 2 }}>✓ Connected{creator.spotifyDisplayName ? ` as ${creator.spotifyDisplayName}` : ""}</div>
              ) : (
                <p style={{ fontSize: 13, color: "var(--muted)", margin: "2px 0 0", maxWidth: 460, lineHeight: 1.5 }}>Connect Spotify to join campaigns that ask you to follow the artist. Free accounts work too.</p>
              )}
            </div>
          </div>
          {creator?.spotifyConnected ? (
            <form action={unlinkSpotify}>
              <button type="submit" style={{ display: "inline-flex", alignItems: "center", padding: "0 16px", height: 38, fontSize: 14, borderRadius: 8, background: "transparent", border: "1px solid rgba(255,80,80,0.4)", color: "#ff5050", cursor: "pointer", fontFamily: "inherit" }}>Disconnect</button>
            </form>
          ) : (
            <a href="/api/spotify/connect" style={{ display: "inline-flex", alignItems: "center", height: 42, padding: "0 20px", fontFamily: "inherit", fontSize: 14, fontWeight: 700, color: "#fff", background: "#1db954", border: "none", borderRadius: 8, textDecoration: "none", whiteSpace: "nowrap" }}>Connect Spotify</a>
          )}
        </div>
      </div>

      {/* Submission history */}
      {submissions.length > 0 && (
        <div style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, overflow: "hidden" }}>
          <div style={{ padding: "18px 22px", borderBottom: "1px solid var(--line)", fontSize: 15, fontWeight: 700 }}>Submission history</div>
          <div style={{ padding: "8px 22px" }}>
            {submissions.map((submission) => (
              <SubmissionRow submission={submission} key={submission.id} />
            ))}
          </div>
        </div>
      )}
    </AppShell>
  );
}
