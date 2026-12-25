-- No previously sent messages acquire a timer. Sequence positions survive
-- redaction so existing read cursors and pagination continue to work.
CREATE TABLE message_lifecycle (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  ttl_seconds integer CHECK (ttl_seconds IN (60,3600,86400,604800)),
  expires_at timestamptz,
  edit_of uuid REFERENCES messages(id) ON DELETE CASCADE,
  deleted_at timestamptz,
  CHECK ((ttl_seconds IS NULL) = (expires_at IS NULL)),
  CHECK (edit_of IS NULL OR (edit_of<>message_id AND expires_at IS NULL))
);
CREATE INDEX message_deadlines ON message_lifecycle (expires_at)
  WHERE expires_at IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX message_edits ON message_lifecycle (edit_of) WHERE edit_of IS NOT NULL;

-- Deadlines apply even if a process is asleep or cleanup is behind.
CREATE VIEW visible_messages AS
SELECT id,dialog_id,seq,sender_id,client_message_id,
       CASE WHEN deleted THEN 'test-text-v1' ELSE format END AS format,
       CASE WHEN deleted THEN 'Удалено' ELSE body END AS body,
       created_at,deleted,expires_at,edit_of
FROM (
  SELECT m.*,x.expires_at,x.edit_of,
         (x.deleted_at IS NOT NULL OR coalesce(x.expires_at<=statement_timestamp(),false)) AS deleted
  FROM messages m LEFT JOIN message_lifecycle x ON x.message_id=m.id
) AS visible;
