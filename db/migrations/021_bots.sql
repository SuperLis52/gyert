CREATE TABLE room_bots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
 name text NOT NULL,
 greeting text NOT NULL,
 commands jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 1,
 UNIQUE(room_id,name)
);
