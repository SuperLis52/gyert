-- Only opaque, encrypted bytes are stored here. File metadata stays inside
-- the signed message. Pending uploads are not visible to the other member.
CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dialog_id uuid NOT NULL REFERENCES dialogs(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_message_id uuid NOT NULL,
  message_id uuid UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  ciphertext bytea NOT NULL,
  bytes integer GENERATED ALWAYS AS (octet_length(ciphertext)) STORED,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (dialog_id, sender_id, client_message_id),
  CHECK (bytes > 0 AND bytes <= 5246976)
);
CREATE INDEX attachment_owner ON attachments(sender_id);
CREATE INDEX attachment_pending ON attachments(created_at) WHERE message_id IS NULL;
