-- Demo collectables only. A pack claim survives transfers, and transferring
-- a gift detaches it from the issuer's account lifecycle.
CREATE TABLE gift_claims (
  account uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE
);
CREATE TABLE gifts (
  serial integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('halo','nova','orbit')),
  wanted text CHECK (wanted IN ('halo','nova','orbit') AND wanted <> kind),
  revision integer NOT NULL DEFAULT 1
);
CREATE INDEX gifts_by_owner ON gifts(owner,serial);
CREATE INDEX gifts_available ON gifts(serial) WHERE wanted IS NOT NULL;
CREATE TABLE gift_activity (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
  action text NOT NULL CHECK(action IN ('sent','received','swap')),
  outgoing integer,
  incoming integer,
  occurred timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gift_activity_recent ON gift_activity(account,id);
