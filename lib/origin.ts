import "server-only";

function normalizeOrigin(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}

// Resolves the canonical public origin for OAuth redirect URIs and Paystack
// callbacks. Prefers an explicit APP_URL (e.g. custom domain), then Render's
// automatically injected RENDER_EXTERNAL_URL, then NEXT_PUBLIC_SITE_URL, then
// the incoming request origin, and finally localhost for local development.
export function getAppOrigin(requestOrigin?: string | null): string {
  return (
    normalizeOrigin(process.env.APP_URL) ??
    normalizeOrigin(process.env.RENDER_EXTERNAL_URL) ??
    normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL) ??
    normalizeOrigin(requestOrigin) ??
    "http://localhost:3000"
  );
}
