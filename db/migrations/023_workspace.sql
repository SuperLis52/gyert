ALTER TABLE saved_messages ADD COLUMN media text CHECK (octet_length(media) BETWEEN 200 AND 7500000);
ALTER TABLE room_members ADD COLUMN moderator boolean NOT NULL DEFAULT false;
ALTER TABLE room_members ADD COLUMN last_seen bigint NOT NULL DEFAULT 0;
ALTER TABLE room_posts ADD COLUMN bot_name text;
ALTER TABLE room_bots ADD COLUMN token_hash text UNIQUE;
CREATE INDEX room_members_moderation ON room_members(room_id) WHERE moderator;
ALTER TABLE story_audience ADD COLUMN reaction text CHECK(reaction IN ('🔥','😂','👏','😮','🥰'));
