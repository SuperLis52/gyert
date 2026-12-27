CREATE TABLE key_cloud (
 user_id uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE,
 armor text NOT NULL CHECK(octet_length(armor)<=20000)
);
CREATE TABLE verified_email (
 user_id uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE,
 address text UNIQUE NOT NULL
);
ALTER TABLE story_audience ADD COLUMN direct boolean NOT NULL DEFAULT false;
