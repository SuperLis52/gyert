-- Existing uploads keep their IDs, media, author and quota. The two bundled
-- originals are assets, not user accounts. Negative cursors sort them last.
ALTER TABLE feed_posts
 ADD COLUMN cover text CHECK(octet_length(cover)<=48000),
 ADD COLUMN channel uuid REFERENCES rooms(id) ON DELETE CASCADE,
 ADD COLUMN studio smallint UNIQUE,
 ALTER COLUMN author DROP NOT NULL,
 ALTER COLUMN media DROP NOT NULL,
 ADD CONSTRAINT feed_source CHECK (
    (studio IS NULL AND author IS NOT NULL AND media IS NOT NULL AND seq>0)
 OR (studio IS NOT NULL AND studio IN (1,2) AND seq=-studio AND author IS NULL
     AND media IS NULL AND channel IS NULL));
CREATE INDEX feed_channel ON feed_posts(channel,seq) WHERE channel IS NOT NULL;
INSERT INTO feed_posts(seq,studio,nonce,caption,mime,duration) OVERRIDING SYSTEM VALUE VALUES
 (-1,1,gen_random_uuid(),'Дважды коснись видео, чтобы поставить лайк.','video/mp4',8000),
 (-2,2,gen_random_uuid(),'Добавь своё видео кнопкой «+» вверху.','video/mp4',8000);

-- Opaque signed phone book. CAS prevents simultaneous imports losing entries.
CREATE TABLE phone_books (
 owner uuid PRIMARY KEY REFERENCES identities(user_id) ON DELETE CASCADE,
 revision uuid NOT NULL DEFAULT gen_random_uuid(),
 armor text NOT NULL CHECK(octet_length(armor) BETWEEN 200 AND 130000)
);
