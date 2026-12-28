-- Enrol once. Leaving later must survive logins, restarts and upgrades.
CREATE FUNCTION public.gyert_join_official() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 INSERT INTO room_members(room_id,user_id)
 SELECT id,NEW.user_id FROM rooms WHERE verified AND kind='channel'
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER gyert_new_subscriber AFTER INSERT ON public.identities
 FOR EACH ROW EXECUTE FUNCTION public.gyert_join_official();

INSERT INTO room_members(room_id,user_id)
 SELECT r.id,i.user_id FROM rooms r CROSS JOIN identities i
 WHERE r.verified AND r.kind='channel'
 ON CONFLICT DO NOTHING;
