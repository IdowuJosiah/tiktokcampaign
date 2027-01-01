# Deploying VoiceRank to Render + Turso

## 1. Create the Turso database

Install the Turso CLI if you don't have it, then create a database and auth token:

```bash
turso auth login
turso db create voicerank
turso db show voicerank --url
turso db tokens create voicerank
```

Save the `libsql://...` URL as `TURSO_DATABASE_URL` and the token as `TURSO_AUTH_TOKEN`.

## 2. Apply the SQLite schema

Run the migration script against your Turso database:

```bash
TURSO_DATABASE_URL="libsql://..." TURSO_AUTH_TOKEN="..." npm run db:push
```

(Or place both values in `.env.local` and run `npm run db:push`.)

## 3. Create the Render service from the Blueprint

1. Push your branch to GitHub.
2. In the [Render Dashboard](https://dashboard.render.com), click **New → Blueprint** and select this repository.
3. Render reads `render.yaml` and creates the `voicerank` Node web service (`npm install && npm run build`, `npm run start`, health check `/`, Node 20).

## 4. Set environment variables in Render

In the Render service's **Environment** tab, populate all `sync: false` secrets:

- `TURSO_DATABASE_URL` — `libsql://...` URL from step 1
- `TURSO_AUTH_TOKEN` — Turso database auth token from step 1
- `SESSION_SECRET` — random 32+ byte hex secret (`openssl rand -hex 32`)
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`
- `PAYSTACK_SECRET_KEY`
- `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET`
- `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET`
- `YOUVERIFY_API_KEY`
- `ADMIN_USERNAME` / `ADMIN_PASSWORD` — required for `/admin/login` in production
- `APP_URL` *(optional)* — set if you attach a custom domain (e.g. `https://app.yourdomain.com`); otherwise Render's `RENDER_EXTERNAL_URL` is used automatically.

## 5. Update OAuth redirect URIs & Paystack webhook

Once Render assigns your service URL (e.g. `https://voicerank.onrender.com`, or your custom `APP_URL`), update the callback URLs in each provider's developer console:

- **Google Cloud Console** (OAuth 2.0 Client → Authorized redirect URIs):
  `https://<your-render-domain>/auth/callback`
- **TikTok Developer Portal** (Login Kit → Redirect URI):
  `https://<your-render-domain>/api/tiktok/callback`
- **Spotify Developer Dashboard** (App Settings → Redirect URIs):
  `https://<your-render-domain>/api/spotify/callback`
- **Paystack Dashboard** (Settings → API Keys & Webhooks → Webhook URL):
  `https://<your-render-domain>/api/paystack/webhook`
