import "server-only";
import { createClient, type Client } from "@libsql/client";

const DB_TIMEOUT_MS = 8000;

async function timeoutFetch(input: RequestInfo | URL, init?: RequestInit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DB_TIMEOUT_MS);

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

let cachedClient: Client | null = null;

export function getDb(): Client {
  if (cachedClient) return cachedClient;

  const url = process.env.TURSO_DATABASE_URL?.trim();
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim();

  if (!url) {
    throw new Error(
      "Missing TURSO_DATABASE_URL environment variable. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN to connect to Turso.",
    );
  }

  if (!authToken && !url.startsWith("file:")) {
    throw new Error(
      "Missing TURSO_AUTH_TOKEN environment variable. Set TURSO_AUTH_TOKEN for remote Turso databases.",
    );
  }

  cachedClient = createClient({
    url,
    authToken,
    fetch: timeoutFetch,
  });

  return cachedClient;
}

// Single shared libSQL client initialized lazily on first use so importing this
// module during build/static analysis doesn't throw before runtime env vars load.
export const db: Client = new Proxy({} as Client, {
  get(_target, prop, receiver) {
    const client = getDb();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
