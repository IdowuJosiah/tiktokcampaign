import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function loadEnvFile(filename) {
  const filePath = path.join(rootDir, filename);
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(".env.local");
loadEnvFile(".env");

const url = process.env.TURSO_DATABASE_URL?.trim();
const authToken = process.env.TURSO_AUTH_TOKEN?.trim();

if (!url) {
  console.error(
    "Error: Missing TURSO_DATABASE_URL environment variable. Set TURSO_DATABASE_URL (and TURSO_AUTH_TOKEN for remote databases) in .env.local or your shell.",
  );
  process.exit(1);
}

if (!authToken && !url.startsWith("file:")) {
  console.error(
    "Error: Missing TURSO_AUTH_TOKEN environment variable. Set TURSO_AUTH_TOKEN for remote Turso databases.",
  );
  process.exit(1);
}

const schemaPath = path.join(rootDir, "database", "turso", "schema.sql");
const schemaSql = fs.readFileSync(schemaPath, "utf8");

const client = createClient({ url, authToken });

try {
  await client.executeMultiple(schemaSql);
  console.log(`Applied ${path.relative(rootDir, schemaPath)} to ${url}`);
} finally {
  client.close();
}
