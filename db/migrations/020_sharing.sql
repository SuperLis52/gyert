CREATE TABLE portrait_access (
 owner uuid REFERENCES identities(user_id) ON DELETE CASCADE,
 viewer uuid REFERENCES identities(user_id) ON DELETE CASCADE,
 PRIMARY KEY(owner,viewer), CHECK(owner<>viewer)
);
-- One-off authorization for the two provisioned accounts only.
INSERT INTO portrait_access(owner,viewer)
 SELECT a.id,b.id FROM users a JOIN account_numbers n ON n.user_id=a.id
 CROSS JOIN users b JOIN account_numbers m ON m.user_id=b.id
 JOIN identities i ON i.user_id=b.id JOIN identities j ON j.user_id=a.id
 WHERE a.username='dev' AND n.number=1 AND b.username='nik' AND m.number=2
 AND EXISTS (SELECT FROM provisioned_handles WHERE handle='nik')
 AND EXISTS (SELECT FROM profiles WHERE user_id=a.id AND visibility='contacts' AND avatar IS NOT NULL)
 AND NOT EXISTS (SELECT FROM blocks WHERE actor=a.id AND peer=b.id OR actor=b.id AND peer=a.id);

CREATE TABLE room_reactions (
 post uuid REFERENCES room_posts(id) ON DELETE CASCADE,
 actor uuid REFERENCES identities(user_id) ON DELETE CASCADE,
 emoji text NOT NULL CHECK(emoji IN ('❤️','👍','🔥','😂','👏','😮')),
 PRIMARY KEY(post,actor)
);
CREATE TABLE room_pins (
 room uuid PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
 post uuid UNIQUE NOT NULL REFERENCES room_posts(id) ON DELETE CASCADE
);
