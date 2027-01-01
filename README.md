# CreatorLink Impact Missions

Phase 1 MVP for TikTok creator missions: brands create campaign instructions, creators submit TikTok links, reviewers verify requirements, and approved rewards flow into creator wallets.

## Setup

Install dependencies:

```bash
npm install
```

Create a local env file:

```bash
cp .env.example .env.local
```

Fill in `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `SESSION_SECRET`, and provider credentials, then push the SQLite schema to Turso:

```bash
npm run db:push
```

See [DEPLOY.md](./DEPLOY.md) for Render + Turso production deployment steps.

## Development

```bash
npm run dev
```

## Checks

```bash
npm run lint
npm run build
```
