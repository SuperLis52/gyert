-- Additive migration. Existing accounts obtain defaults lazily.
CREATE TABLE profiles (
  user_id uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE,
  nickname text NOT NULL DEFAULT '' CHECK (char_length(nickname) <= 48),
  bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 160),
  avatar text CHECK (octet_length(avatar) <= 87407),
  visibility text NOT NULL DEFAULT 'contacts' CHECK (visibility IN ('everyone','contacts','nobody')),
  allow_messages text NOT NULL DEFAULT 'everyone' CHECK (allow_messages IN ('everyone','contacts')),
  notify text NOT NULL DEFAULT 'all' CHECK (notify IN ('all','contacts','none'))
);

-- A contact belongs to exactly one address book. It does not imply reciprocity.
CREATE TABLE contacts (
  owner uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
  peer uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
  private_avatar text CHECK (octet_length(private_avatar) BETWEEN 200 AND 130000),
  PRIMARY KEY(owner,peer),
  CHECK (owner <> peer)
);
CREATE INDEX contacts_by_peer ON contacts(peer,owner);
