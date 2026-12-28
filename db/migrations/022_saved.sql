CREATE TABLE saved_messages (
 owner uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
 id uuid NOT NULL,
 seq bigserial NOT NULL,
 armor text CHECK(octet_length(armor) BETWEEN 200 AND 30000),
 PRIMARY KEY(owner,id), UNIQUE(owner,seq)
);
