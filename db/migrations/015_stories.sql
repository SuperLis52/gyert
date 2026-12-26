CREATE TABLE stories (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 author uuid NOT NULL REFERENCES identities(user_id) ON DELETE CASCADE,
 nonce uuid NOT NULL,
 caption text NOT NULL CHECK (char_length(caption) <= 500),
 media bytea,
 mime text CHECK(mime IN ('image/jpeg','video/mp4','video/webm')),
 bytes integer GENERATED ALWAYS AS (coalesce(octet_length(media),0)) STORED,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 UNIQUE(author,nonce),
 CHECK ((mime IS NULL) = (media IS NULL)),
 CHECK (octet_length(media)<=5242880 AND octet_length(media)>0),
 CHECK (caption<>'' OR media IS NOT NULL)
);
CREATE INDEX story_expiry ON stories(expires_at);
CREATE TABLE story_audience (
 story uuid REFERENCES stories ON DELETE CASCADE,
 viewer uuid REFERENCES identities(user_id) ON DELETE CASCADE,
 seen boolean NOT NULL DEFAULT false,
 liked boolean NOT NULL DEFAULT false,
 PRIMARY KEY (viewer,story)
);
CREATE INDEX story_viewers ON story_audience(story);
