CREATE TABLE rooms (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES identities ON DELETE CASCADE,
 kind text NOT NULL CHECK (kind IN ('group','channel')),
 title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 64),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX rooms_owner ON rooms(owner_id);
CREATE INDEX rooms_recent ON rooms(updated_at DESC);
CREATE TABLE room_members (
 room_id uuid REFERENCES rooms ON DELETE CASCADE,
 user_id uuid REFERENCES identities ON DELETE CASCADE,
 PRIMARY KEY (room_id,user_id)
);
CREATE INDEX room_members_user ON room_members(user_id);
CREATE TABLE room_posts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 room_id uuid NOT NULL REFERENCES rooms ON DELETE CASCADE,
 author uuid NOT NULL REFERENCES identities ON DELETE CASCADE,
 nonce uuid NOT NULL,
 body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(room_id,author,nonce)
);
CREATE INDEX room_history ON room_posts(room_id,seq DESC);
CREATE INDEX room_posts_author ON room_posts(author);
CREATE TABLE room_reports (
 post_id uuid REFERENCES room_posts ON DELETE CASCADE,
 actor uuid REFERENCES identities ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(post_id,actor)
);
