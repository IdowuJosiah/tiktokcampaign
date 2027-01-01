-- Consolidated Turso (libSQL / SQLite) schema for CreatorLink / VoiceRank.
--
-- Converted from the Postgres schema in database/phase-1-schema.sql and
-- subsequent database/add-*.sql & scripts/add-*.sql migrations (latest
-- definitions win).
--
-- Conventions:
--   - UUIDs stored as TEXT (generated in app code via crypto.randomUUID())
--   - Timestamps stored as ISO-8601 UTC TEXT (DEFAULT CURRENT_TIMESTAMP)
--   - JSONB columns stored as JSON TEXT
--   - Money amounts stored as INTEGER minor units (kobo / cents)
--   - Booleans stored as INTEGER 0/1
--   - Postgres enums enforced via CHECK constraints
--   - Stored procedures/functions and RLS are handled in application code

PRAGMA foreign_keys = ON;

-- 1. users
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('brand', 'creator', 'admin')),
  password_hash TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. brands
CREATE TABLE IF NOT EXISTS brands (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  name TEXT NOT NULL,
  website TEXT,
  category TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. creators
CREATE TABLE IF NOT EXISTS creators (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  display_name TEXT NOT NULL,
  tiktok_handle TEXT NOT NULL UNIQUE,
  tiktok_verification_code TEXT,
  tiktok_verified_at TEXT,
  tiktok_open_id TEXT,
  tiktok_username TEXT,
  tiktok_avatar_url TEXT,
  tiktok_access_token TEXT,
  tiktok_refresh_token TEXT,
  tiktok_token_expires_at TEXT,
  spotify_user_id TEXT,
  spotify_display_name TEXT,
  spotify_access_token TEXT,
  spotify_refresh_token TEXT,
  spotify_token_expires_at TEXT,
  spotify_connected_at TEXT,
  country TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS creators_tiktok_open_id_key
  ON creators (tiktok_open_id)
  WHERE tiktok_open_id IS NOT NULL;

-- 4. missions
CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL REFERENCES brands(id),
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  reward_pool_cents INTEGER NOT NULL CHECK (reward_pool_cents >= 0),
  payout_per_3_submissions_cents INTEGER NOT NULL DEFAULT 0 CHECK (payout_per_3_submissions_cents >= 0),
  payout_tiers TEXT,
  deadline TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'closed', 'rejected')),
  required_hashtag TEXT NOT NULL,
  required_sound TEXT,
  minimum_views INTEGER NOT NULL DEFAULT 0,
  views_per_submission INTEGER NOT NULL DEFAULT 0,
  minimum_follower_count INTEGER,
  minimum_video_seconds INTEGER NOT NULL DEFAULT 0 CHECK (minimum_video_seconds >= 0),
  disclosure_required INTEGER NOT NULL DEFAULT 1 CHECK (disclosure_required IN (0, 1)),
  deposit_reference TEXT,
  funded_at TEXT,
  approved_at TEXT,
  rejection_reason TEXT,
  rejected_at TEXT,
  rules TEXT NOT NULL DEFAULT '[]',
  spotify_track_url TEXT,
  spotify_track_id TEXT,
  spotify_track_name TEXT,
  spotify_artist_id TEXT,
  spotify_artist_name TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS missions_status_idx ON missions (status);

-- 5. submissions
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL REFERENCES missions(id),
  creator_id TEXT NOT NULL REFERENCES creators(id),
  tiktok_url TEXT NOT NULL,
  caption TEXT,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'in_review', 'approved', 'needs_fix', 'rejected')),
  hashtag_ok INTEGER NOT NULL DEFAULT 0 CHECK (hashtag_ok IN (0, 1)),
  sound_ok INTEGER NOT NULL DEFAULT 0 CHECK (sound_ok IN (0, 1)),
  disclosure_ok INTEGER NOT NULL DEFAULT 0 CHECK (disclosure_ok IN (0, 1)),
  deadline_ok INTEGER NOT NULL DEFAULT 0 CHECK (deadline_ok IN (0, 1)),
  public_video_ok INTEGER NOT NULL DEFAULT 0 CHECK (public_video_ok IN (0, 1)),
  reward_cents INTEGER NOT NULL DEFAULT 0 CHECK (reward_cents >= 0),
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (mission_id, creator_id, tiktok_url)
);

CREATE INDEX IF NOT EXISTS submissions_status_idx ON submissions (status);
CREATE INDEX IF NOT EXISTS submissions_mission_idx ON submissions (mission_id);

-- 6. submission_metrics
CREATE TABLE IF NOT EXISTS submission_metrics (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  saves INTEGER,
  captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. submission_scores (retained from phase-1-schema.sql; queried by repository.ts)
CREATE TABLE IF NOT EXISTS submission_scores (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  instruction_match INTEGER NOT NULL CHECK (instruction_match BETWEEN 0 AND 100),
  reach_quality INTEGER NOT NULL CHECK (reach_quality BETWEEN 0 AND 100),
  engagement_depth INTEGER NOT NULL CHECK (engagement_depth BETWEEN 0 AND 100),
  authenticity INTEGER NOT NULL CHECK (authenticity BETWEEN 0 AND 100),
  brand_safety INTEGER NOT NULL CHECK (brand_safety BETWEEN 0 AND 100),
  composite INTEGER NOT NULL CHECK (composite BETWEEN 0 AND 100),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 8. submission_reviews (retained from phase-1-schema.sql; written on submission review)
CREATE TABLE IF NOT EXISTS submission_reviews (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  reviewer_user_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'request_fix', 'reject')),
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 9. wallet_transactions
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES creators(id),
  submission_id TEXT REFERENCES submissions(id),
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'available', 'paid', 'reversed')),
  label TEXT NOT NULL,
  paystack_transfer_reference TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS wallet_transactions_creator_idx
  ON wallet_transactions (creator_id);
CREATE INDEX IF NOT EXISTS wallet_transactions_transfer_ref_idx
  ON wallet_transactions (paystack_transfer_reference)
  WHERE paystack_transfer_reference IS NOT NULL;

-- 10. brand_wallet_transactions
CREATE TABLE IF NOT EXISTS brand_wallet_transactions (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL REFERENCES brands(id),
  mission_id TEXT REFERENCES missions(id),
  amount_cents INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('deposit', 'campaign_funding', 'refund')),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  label TEXT,
  paystack_reference TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS brand_wallet_transactions_brand_id_idx
  ON brand_wallet_transactions (brand_id);
CREATE UNIQUE INDEX IF NOT EXISTS brand_wallet_transactions_paystack_ref_uniq
  ON brand_wallet_transactions (paystack_reference)
  WHERE paystack_reference IS NOT NULL;

-- 11. creator_payout_profiles
CREATE TABLE IF NOT EXISTS creator_payout_profiles (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL UNIQUE REFERENCES creators(id),
  bank_name TEXT NOT NULL,
  bank_code TEXT,
  account_number TEXT NOT NULL,
  account_name TEXT NOT NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 12. spotify_campaign_actions
CREATE TABLE IF NOT EXISTS spotify_campaign_actions (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL REFERENCES missions(id),
  creator_id TEXT NOT NULL REFERENCES creators(id),
  action_type TEXT NOT NULL DEFAULT 'follow_artist',
  spotify_artist_id TEXT NOT NULL,
  completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (mission_id, creator_id)
);

CREATE INDEX IF NOT EXISTS spotify_campaign_actions_creator_idx
  ON spotify_campaign_actions (creator_id);

-- 13. creator_identity_verifications
CREATE TABLE IF NOT EXISTS creator_identity_verifications (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL UNIQUE REFERENCES creators(id),
  legal_name TEXT NOT NULL,
  nin TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verified_at TEXT
);
