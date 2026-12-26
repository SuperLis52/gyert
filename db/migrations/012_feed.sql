-- Additive. Existing dialogs, media, access rules and users are untouched.
CREATE TABLE feed_posts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 author uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
 nonce uuid NOT NULL,
 caption text NOT NULL CHECK (char_length(caption) <= 500),
 media bytea NOT NULL CHECK (octet_length(media) BETWEEN 1 AND 5242880),
 bytes integer GENERATED ALWAYS AS (octet_length(media)) STORED,
 mime text NOT NULL CHECK (mime IN ('video/mp4','video/webm')),
 duration integer NOT NULL CHECK (duration BETWEEN 1 AND 60000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(author,nonce)
);
CREATE INDEX feed_author ON feed_posts(author,seq);
CREATE TABLE feed_flags (
 post uuid REFERENCES feed_posts ON DELETE CASCADE,
 actor uuid REFERENCES identities(user_id) ON DELETE CASCADE,
 kind text CHECK (kind IN ('like','save','report')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(post,actor,kind)
);
CREATE INDEX feed_by_actor ON feed_flags(actor,kind,post);
CREATE TABLE feed_comments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 post uuid NOT NULL REFERENCES feed_posts ON DELETE CASCADE,
 author uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
 nonce uuid NOT NULL,
 body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(author,nonce)
);
CREATE INDEX feed_thread ON feed_comments(post,created_at);
