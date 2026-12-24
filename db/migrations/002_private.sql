ALTER TABLE messages DROP CONSTRAINT messages_format_check, DROP CONSTRAINT messages_body_check;
ALTER TABLE messages ADD CONSTRAINT message_encoding CHECK (
 (format='test-text-v1' AND char_length(body) BETWEEN 1 AND 4000) OR
 (format='openpgp-v1' AND char_length(body) BETWEEN 200 AND 30000)
);
CREATE TABLE public_keys(user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE, armor text NOT NULL UNIQUE);
CREATE TABLE blocks(actor uuid REFERENCES users, peer uuid REFERENCES users, PRIMARY KEY(actor,peer));
CREATE TABLE reports(actor uuid REFERENCES users, peer uuid REFERENCES users, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor,peer));
