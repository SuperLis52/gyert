ALTER TABLE rooms ADD COLUMN verified boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_official_channel ON rooms(verified) WHERE verified;
DO $$
DECLARE founder uuid; previous uuid; channel_id uuid; candidate text;
BEGIN
 SELECT u.id INTO founder FROM users u JOIN identities i ON i.user_id=u.id
 JOIN account_numbers n ON n.user_id=u.id WHERE u.username='dev' AND n.number=1;
 IF founder IS NULL THEN RETURN; END IF;
 FOR candidate IN SELECT unnest(ARRAY['Gyert','Ellis Zamotti']) LOOP
   SELECT id INTO previous FROM rooms WHERE owner_id=founder AND kind='channel'
     AND lower(trim(title))=lower(candidate) ORDER BY updated_at DESC LIMIT 1;
   IF candidate='Ellis Zamotti' THEN
     PERFORM set_config('gyert.action',CASE WHEN previous IS NULL THEN 'created' ELSE 'kept' END,true);
   END IF;
   IF previous IS NOT NULL AND candidate='Ellis Zamotti'
     AND (SELECT count(*) FROM rooms WHERE owner_id=founder AND kind='channel' AND lower(trim(title))=lower(candidate))=1
     AND NOT EXISTS(SELECT FROM room_posts WHERE room_id=previous)
     AND NOT EXISTS(SELECT FROM feed_posts WHERE channel=previous)
     AND NOT EXISTS(SELECT FROM room_bots WHERE room_id=previous)
   THEN
     PERFORM set_config('gyert.action','replaced',true);
     DELETE FROM rooms WHERE id=previous;
     previous:=NULL;
   END IF;
   IF previous IS NULL THEN
     INSERT INTO rooms(owner_id,kind,title,verified) VALUES(founder,'channel',candidate,candidate='Gyert') RETURNING id INTO channel_id;
   ELSE
     channel_id:=previous;
     IF candidate='Gyert' THEN UPDATE rooms SET verified=true,title=candidate WHERE id=channel_id; END IF;
   END IF;
   INSERT INTO room_members(room_id,user_id) VALUES(channel_id,founder) ON CONFLICT DO NOTHING;
 END LOOP;
END $$;
