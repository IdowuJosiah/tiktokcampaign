-- Minimum video length requirement for a campaign.
--
-- TikTok's Display API exposes each video's `duration` (seconds) on the
-- video/list endpoint we already call, so this is a reliable hard gate at
-- submit time — the same category of check as minimum_views, not a heuristic
-- like the sound check.
--
-- 0 (the default) means no minimum.
alter table missions
  add column if not exists minimum_video_seconds integer not null default 0
  check (minimum_video_seconds >= 0);

-- Remember to reload PostgREST's schema cache after running this:
--   notify pgrst, 'reload schema';
