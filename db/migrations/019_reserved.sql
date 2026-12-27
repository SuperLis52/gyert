ALTER TABLE users DROP CONSTRAINT users_username_check,
 ADD CONSTRAINT users_username_check CHECK(username IN ('dev','nik') OR username ~ '^[a-z][a-z0-9]{4,31}$');
CREATE TABLE pending_email (
 user_id uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE,
 address text UNIQUE NOT NULL
);
