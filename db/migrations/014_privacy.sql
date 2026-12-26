-- Only new preferences. A self row is the account-wide opt-out.
CREATE TABLE privacy_exceptions (
  owner uuid REFERENCES identities(user_id) ON DELETE CASCADE,
  peer uuid REFERENCES identities(user_id) ON DELETE CASCADE,
  hide_reads boolean NOT NULL DEFAULT false,
  hide_presence boolean NOT NULL DEFAULT false,
  PRIMARY KEY(owner, peer)
);
CREATE INDEX privacy_reverse ON privacy_exceptions(peer);
