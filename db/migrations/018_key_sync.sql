CREATE TABLE key_sync (
 user_id uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE,
 salt text NOT NULL CHECK(salt ~ '^[0-9a-f]{64}$'),
 armor text CHECK(octet_length(armor)<=20000)
);
