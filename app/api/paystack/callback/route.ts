import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { verifyPaystackTransaction } from "@/lib/paystack";
import { extractErrorMessage } from "@/lib/errors";
import { getAppUrl } from "@/lib/origin";

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const msg = error instanceof Error ? error.message : String(error);
  return code.startsWith("SQLITE_CONSTRAINT") || msg.toLowerCase().includes("unique constraint");
}

export async function GET(request: NextRequest) {
  const session = await getAppSession();
  if (!session || session.role !== "brand") {
    return NextResponse.redirect(getAppUrl("/login?error=brand_required", request.url));
  }

  const reference = new URL(request.url).searchParams.get("reference");
  if (!reference) {
    return NextResponse.redirect(getAppUrl("/brand/wallet?error=deposit_verification_failed", request.url));
  }

  try {
    const existingRes = await db.execute({
      sql: "SELECT id FROM brand_wallet_transactions WHERE paystack_reference = ? LIMIT 1",
      args: [reference],
    });
    if (existingRes.rows.length > 0) {
      return NextResponse.redirect(getAppUrl("/brand/wallet?success=funds_added", request.url));
    }

    const brandRes = await db.execute({
      sql: "SELECT id FROM brands WHERE owner_user_id = ? ORDER BY created_at ASC LIMIT 1",
      args: [session.id],
    });
    const brandRow = brandRes.rows[0];
    if (!brandRow) throw new Error("Brand profile not found.");
    const brandId = String(brandRow.id);

    const result = await verifyPaystackTransaction(reference);
    if (!result.success) {
      return NextResponse.redirect(getAppUrl("/brand/wallet?error=deposit_not_successful", request.url));
    }

    // Verify this Paystack transaction actually belongs to the signed-in brand
    // so one brand cannot replay another brand's deposit reference.
    const metaBrandId = typeof result.metadata?.brand_id === "string" ? result.metadata.brand_id : null;
    const belongsToBrand = metaBrandId
      ? metaBrandId === brandId
      : reference.startsWith(`brand_${brandId.slice(0, 8)}_`);
    if (!belongsToBrand) {
      return NextResponse.redirect(getAppUrl("/brand/wallet?error=deposit_verification_failed", request.url));
    }

    try {
      await db.execute({
        sql: `INSERT INTO brand_wallet_transactions (
                id, brand_id, amount_cents, type, status, paystack_reference
              ) VALUES (?, ?, ?, 'deposit', 'completed', ?)`,
        args: [randomUUID(), brandId, result.amountCents, reference],
      });
    } catch (insertError) {
      // Ignore unique constraint error in case the Paystack webhook already credited it.
      if (!isUniqueConstraintError(insertError)) throw insertError;
    }

    return NextResponse.redirect(getAppUrl("/brand/wallet?success=funds_added", request.url));
  } catch (error) {
    const message = extractErrorMessage(error, "Deposit verification failed.");
    console.error("Paystack callback failed:", message, error);
    return NextResponse.redirect(getAppUrl("/brand/wallet?error=deposit_verification_failed", request.url));
  }
}
