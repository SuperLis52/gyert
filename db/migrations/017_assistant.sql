CREATE TABLE assistant_history (
 owner uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE,
 revision uuid NOT NULL DEFAULT gen_random_uuid(),
 armor text NOT NULL CHECK(octet_length(armor) BETWEEN 200 AND 130000)
);
