/*
# Add watch filters and Twitter session table

1. Modified Tables
- `twitter_watches`
  - `include_retweets` (boolean, default false) — whether retweets are forwarded too
  - `media_filter` (text, default 'image') — what to forward: 'image' (image posts only),
    'text' (text-only posts), or 'all' (everything)
2. New Tables
- `twitter_sessions`: single-row record of the authenticated Twitter/X session used for
  reading feeds. Stores the session mode, the account name, and when it last worked.
  The auth token itself stays in `.env`, never in the database.
3. Security
- Enable RLS on `twitter_sessions`.
- Single-tenant bot state, intentionally shared: allow anon + authenticated full access.
- Grant SELECT/INSERT/UPDATE to anon, authenticated, and service_role (the bot uses service_role).
*/
ALTER TABLE twitter_watches ADD COLUMN IF NOT EXISTS include_retweets boolean NOT NULL DEFAULT false;
ALTER TABLE twitter_watches ADD COLUMN IF NOT EXISTS media_filter text NOT NULL DEFAULT 'image';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'twitter_watches_media_filter_check') THEN
    ALTER TABLE twitter_watches ADD CONSTRAINT twitter_watches_media_filter_check
      CHECK (media_filter IN ('image', 'text', 'all'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS twitter_sessions (
  id integer PRIMARY KEY DEFAULT 1,
  mode text NOT NULL DEFAULT 'user',
  username text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO twitter_sessions (id, mode) VALUES (1, 'user') ON CONFLICT (id) DO NOTHING;

ALTER TABLE twitter_sessions ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON twitter_sessions TO anon, authenticated, service_role;

DROP POLICY IF EXISTS "anon_select_sessions" ON twitter_sessions;
CREATE POLICY "anon_select_sessions" ON twitter_sessions
FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_upsert_sessions" ON twitter_sessions;
CREATE POLICY "anon_upsert_sessions" ON twitter_sessions
FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_update_sessions" ON twitter_sessions;
CREATE POLICY "anon_update_sessions" ON twitter_sessions
FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
