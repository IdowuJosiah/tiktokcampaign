import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

const INITIALIZE_URL = "https://api.paystack.co/transaction/initialize";
const VERIFY_URL = "https://api.paystack.co/transaction/verify";
const RECIPIENT_URL = "https://api.paystack.co/transferrecipient";
const TRANSFER_URL = "https://api.paystack.co/transfer";

export async function initializePaystackTransaction(params: {
  email: string;
  amountCents: number;
  reference: string;
  callbackUrl: string;
  metadata?: Record<string, unknown>;
}) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) throw new Error("PAYSTACK_SECRET_KEY is not configured.");

  const response = await fetch(INITIALIZE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: params.email,
      amount: params.amountCents,
      reference: params.reference,
      callback_url: params.callbackUrl,
      ...(params.metadata ? { metadata: params.metadata } : {}),
    }),
  });

  const payload = await response.json();
  if (!response.ok || !payload?.status) {
    throw new Error(payload?.message || "Could not initialize Paystack transaction.");
  }

  return payload.data.authorization_url as string;
}

export async function verifyPaystackTransaction(reference: string) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) throw new Error("PAYSTACK_SECRET_KEY is not configured.");

  const response = await fetch(`${VERIFY_URL}/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
    cache: "no-store",
  });

  const payload = await response.json();
  if (!response.ok || !payload?.status) {
    throw new Error(payload?.message || "Could not verify Paystack transaction.");
  }

  return {
    success: payload.data.status === "success",
    amountCents: payload.data.amount as number,
    currency: payload.data.currency as string,
    metadata: (payload.data.metadata ?? null) as Record<string, unknown> | null,
  };
}

export async function createPaystackTransferRecipient(params: {
  name: string;
  accountNumber: string;
  bankCode: string;
}) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) throw new Error("PAYSTACK_SECRET_KEY is not configured.");

  const response = await fetch(RECIPIENT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "nuban",
      name: params.name,
      account_number: params.accountNumber,
      bank_code: params.bankCode,
      currency: "NGN",
    }),
  });

  const payload = await response.json();
  if (!response.ok || !payload?.status) {
    throw new Error(payload?.message || "Could not create Paystack transfer recipient.");
  }

  return payload.data.recipient_code as string;
}

export async function initiatePaystackTransfer(params: {
  amountCents: number;
  recipientCode: string;
  reason: string;
  reference?: string;
}) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey) throw new Error("PAYSTACK_SECRET_KEY is not configured.");

  const response = await fetch(TRANSFER_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      source: "balance",
      amount: params.amountCents,
      recipient: params.recipientCode,
      reason: params.reason,
      ...(params.reference ? { reference: params.reference } : {}),
    }),
  });

  const payload = await response.json();
  if (!response.ok || !payload?.status) {
    throw new Error(payload?.message || "Could not initiate Paystack transfer.");
  }

  return payload.data.transfer_code as string;
}

export function verifyPaystackWebhookSignature(rawBody: string, signature: string): boolean {
  const secretKey = process.env.PAYSTACK_SECRET_KEY;
  if (!secretKey || !signature) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signature, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}
