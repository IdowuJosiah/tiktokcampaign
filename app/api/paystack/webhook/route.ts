import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyPaystackWebhookSignature } from "@/lib/paystack";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const msg = error instanceof Error ? error.message : String(error);
  return code.startsWith("SQLITE_CONSTRAINT") || msg.toLowerCase().includes("unique constraint");
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-paystack-signature") ?? "";

  if (!verifyPaystackWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  let event: { event?: string; data?: Record<string, unknown> };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const data = event.data ?? {};

  try {
    if (event.event === "charge.success") {
      const reference = typeof data.reference === "string" ? data.reference : null;
      const amountCents = typeof data.amount === "number" ? data.amount : 0;
      const metadata = (data.metadata ?? null) as Record<string, unknown> | null;
      const brandId = typeof metadata?.brand_id === "string" ? metadata.brand_id : null;

      if (reference && amountCents > 0 && brandId && uuidPattern.test(brandId)) {
        try {
          await db.execute({
            sql: `INSERT INTO brand_wallet_transactions (
                    id, brand_id, amount_cents, type, status, paystack_reference
                  ) VALUES (?, ?, ?, 'deposit', 'completed', ?)`,
            args: [randomUUID(), brandId, amountCents, reference],
          });
        } catch (error) {
          // Ignore unique constraint violation (already credited via callback or earlier webhook).
          if (!isUniqueConstraintError(error)) throw error;
        }
      }
    } else if (event.event === "transfer.success") {
      const reference = typeof data.reference === "string" ? data.reference : null;
      if (reference) {
        await db.execute({
          sql: "UPDATE wallet_transactions SET status = 'paid' WHERE paystack_transfer_reference = ? AND status = 'pending'",
          args: [reference],
        });
      }
    } else if (event.event === "transfer.failed" || event.event === "transfer.reversed") {
      const reference = typeof data.reference === "string" ? data.reference : null;
      if (reference) {
        await db.execute({
          sql: "UPDATE wallet_transactions SET status = 'available', paystack_transfer_reference = NULL WHERE paystack_transfer_reference = ? AND status IN ('pending', 'paid')",
          args: [reference],
        });
      }
    }
  } catch (error) {
    console.error("Paystack webhook processing failed:", error);
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
