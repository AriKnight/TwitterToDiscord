/*
# Twitter-to-Discord watch tables

1. New Tables
- `twitter_watches`: one row per monitored Twitter/X account.
  - `id` (uuid, primary key)
  - `twitter_username` (text, not null) — handle without the @
  - `discord_channel_id` (text, not null) — Discord channel that receives forwarded posts
  - `role_id` (text, nullable) — Discord role to mention as an alert on each new post
  - `created_at` (timestamptz)
- `processed_tweets`: records of tweets already forwarded, to prevent duplicates.
  - `tweet_id` (text, not null)
  - `watch_id` (uuid, references twitter_watches)
  - `forwarded_at` (timestamptz)
  - primary key (tweet_id, watch_id)
2. Security
- Enable RLS on both tables.
- Single-tenant bot config data, intentionally shared: allow anon + authenticated full access.
- Grant SELECT/INSERT/DELETE to anon, authenticated, and service_role (the bot uses service_role).
*/
CREATE TABLE IF NOT EXISTS twitter_watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  twitter_username text NOT NULL,
  discord_channel_id text NOT NULL,
  role_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS processed_tweets (
  tweet_id text NOT NULL,
  watch_id uuid NOT NULL REFERENCES twitter_watches(id) ON DELETE CASCADE,
  forwarded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tweet_id, watch_id)
);

ALTER TABLE twitter_watches ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_tweets ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, DELETE ON twitter_watches TO anon, authenticated, service_role;
GRANT SELECT, INSERT ON processed_tweets TO anon, authenticated, service_role;

DROP POLICY IF EXISTS "anon_select_watches" ON twitter_watches;
CREATE POLICY "anon_select_watches" ON twitter_watches
FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_watches" ON twitter_watches;
CREATE POLICY "anon_insert_watches" ON twitter_watches
FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_delete_watches" ON twitter_watches;
CREATE POLICY "anon_delete_watches" ON twitter_watches
FOR DELETE TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_select_processed" ON processed_tweets;
CREATE POLICY "anon_select_processed" ON processed_tweets
FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_processed" ON processed_tweets;
CREATE POLICY "anon_insert_processed" ON processed_tweets
FOR INSERT TO anon, authenticated WITH CHECK (true);
