CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text UNIQUE NOT NULL CHECK (username ~ '^[a-z][a-z0-9]{4,31}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE identities (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  password_hash text NOT NULL
);
CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  digest text UNIQUE NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  used_at timestamptz,
  used_by uuid REFERENCES users ON DELETE SET NULL
);
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  digest text UNIQUE NOT NULL,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX session_owner ON sessions(user_id);
CREATE TABLE dialogs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lo uuid NOT NULL REFERENCES users,
  hi uuid NOT NULL REFERENCES users,
  last_seq integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (lo < hi), UNIQUE (lo, hi)
);
CREATE INDEX dialog_lo ON dialogs(lo, updated_at DESC);
CREATE INDEX dialog_hi ON dialogs(hi, updated_at DESC);
CREATE VIEW members AS
  SELECT id AS dialog_id, lo AS user_id, hi AS peer_id FROM dialogs
  UNION ALL SELECT id, hi, lo FROM dialogs;
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dialog_id uuid NOT NULL REFERENCES dialogs,
  seq integer NOT NULL CHECK (seq > 0),
  sender_id uuid NOT NULL REFERENCES users,
  client_message_id uuid NOT NULL,
  format text NOT NULL CHECK (format = 'test-text-v1'),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (dialog_id, seq),
  UNIQUE (dialog_id, sender_id, client_message_id)
);
CREATE TABLE read_cursors (
  user_id uuid NOT NULL REFERENCES users,
  dialog_id uuid NOT NULL REFERENCES dialogs,
  seq integer NOT NULL CHECK (seq > 0),
  PRIMARY KEY (user_id,dialog_id),
  FOREIGN KEY (dialog_id,seq) REFERENCES messages(dialog_id,seq)
);
