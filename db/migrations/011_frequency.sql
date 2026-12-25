-- Test bids only. No account balance, real asset, or username changes.
CREATE TABLE frequency_trials (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 seller uuid NOT NULL UNIQUE REFERENCES identities(user_id) ON DELETE CASCADE,
 handle text NOT NULL UNIQUE,
 bidder uuid REFERENCES identities(user_id) ON DELETE SET NULL,
 cents integer NOT NULL CHECK (cents BETWEEN 5000 AND 100000000),
 initial integer NOT NULL CHECK (initial BETWEEN 5000 AND cents),
 ends timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '7 days'),
 CHECK (bidder IS NULL OR bidder<>seller)
);
CREATE INDEX frequency_ends ON frequency_trials(ends DESC);
