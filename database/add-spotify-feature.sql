-- Spotify "follow the artist" campaign action.
--
-- Artists (brands) can attach a Spotify track to a mission. Creators connect
-- their Spotify account and follow the track's primary artist to unlock the
-- campaign. We store follow/save actions — NEVER counted streams, which Spotify
-- prohibits as artificial/incentivized streaming.

-- 1. Per-creator Spotify connection (mirrors the tiktok_* columns on creators).
alter table creators add column if not exists spotify_user_id text;
alter table creators add column if not exists spotify_display_name text;
alter table creators add column if not exists spotify_access_token text;
alter table creators add column if not exists spotify_refresh_token text;
alter table creators add column if not exists spotify_token_expires_at timestamptz;
alter table creators add column if not exists spotify_connected_at timestamptz;

-- 2. Per-mission Spotify track (all nullable — a mission may have no Spotify action).
alter table missions add column if not exists spotify_track_url text;
alter table missions add column if not exists spotify_track_id text;
alter table missions add column if not exists spotify_track_name text;
alter table missions add column if not exists spotify_artist_id text;
alter table missions add column if not exists spotify_artist_name text;

-- 3. Record of completed campaign actions (one per creator per mission).
create table if not exists spotify_campaign_actions (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null references missions(id),
  creator_id uuid not null references creators(id),
  action_type text not null default 'follow_artist',
  spotify_artist_id text not null,
  completed_at timestamptz not null default now(),
  unique (mission_id, creator_id)
);

create index if not exists spotify_campaign_actions_creator_idx
  on spotify_campaign_actions (creator_id);

-- Match the default-deny RLS policy used across all other tables.
alter table spotify_campaign_actions enable row level security;

notify pgrst, 'reload schema';
