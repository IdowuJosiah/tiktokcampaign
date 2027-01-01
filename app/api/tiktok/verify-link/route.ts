import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { fetchTikTokVideoAuthor } from "@/lib/tiktok";

function isTikTokUrl(value: string) {
  try {
    const url = new URL(value);
    return url.hostname === "tiktok.com" || url.hostname.endsWith(".tiktok.com");
  } catch {
    return false;
  }
}

// Verifies a single TikTok link before submission so creators see per-link
// problems (bad link, wrong account) as they type, instead of only after
// submitting the whole batch. Uses the same public oEmbed ownership check the
// submit action runs. Deeper checks (minimum views, required sound) still run
// on submit because they require the video-list API and the mission context.
export async function GET(request: NextRequest) {
  const session = await getAppSession();
  if (!session || session.role !== "creator") {
    return NextResponse.json({ ok: false, reason: "creator_required" }, { status: 401 });
  }

  const url = request.nextUrl.searchParams.get("url")?.trim() ?? "";
  if (!url || !isTikTokUrl(url)) {
    return NextResponse.json({ ok: false, reason: "invalid" });
  }

  let creator: {
    tiktok_verified_at: string | null;
    tiktok_username: string | null;
    tiktok_handle: string | null;
  } | null = null;
  try {
    const res = await db.execute({
      sql: "SELECT tiktok_verified_at, tiktok_username, tiktok_handle FROM creators WHERE user_id = ? LIMIT 1",
      args: [session.id],
    });
    const row = res.rows[0];
    if (row) {
      creator = {
        tiktok_verified_at: row.tiktok_verified_at ? String(row.tiktok_verified_at) : null,
        tiktok_username: row.tiktok_username ? String(row.tiktok_username) : null,
        tiktok_handle: row.tiktok_handle ? String(row.tiktok_handle) : null,
      };
    }
  } catch {
    return NextResponse.json({ ok: false, reason: "unavailable" }, { status: 503 });
  }

  if (!creator || !creator.tiktok_verified_at) {
    return NextResponse.json({ ok: false, reason: "tiktok_required" });
  }

  const ownerHandle = (
    creator.tiktok_username ||
    creator.tiktok_handle?.replace(/^@/, "") ||
    ""
  ).toLowerCase();
  if (!ownerHandle) {
    return NextResponse.json({ ok: false, reason: "tiktok_required" });
  }

  let author: string | null;
  try {
    author = await fetchTikTokVideoAuthor(url);
  } catch {
    return NextResponse.json({ ok: false, reason: "unavailable" }, { status: 503 });
  }

  if (!author) {
    return NextResponse.json({ ok: false, reason: "not_found" });
  }
  if (author !== ownerHandle) {
    return NextResponse.json({ ok: false, reason: "ownership" });
  }

  return NextResponse.json({ ok: true });
}
