LOCK TABLE public.users,public.profiles IN SHARE ROW EXCLUSIVE MODE;
CREATE SCHEMA gyert_before_009;
REVOKE ALL ON SCHEMA gyert_before_009 FROM PUBLIC;
CREATE TABLE gyert_before_009.users AS TABLE public.users;
CREATE TABLE gyert_before_009.profiles AS TABLE public.profiles;
REVOKE ALL ON ALL TABLES IN SCHEMA gyert_before_009 FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(TABLE public.users EXCEPT ALL TABLE gyert_before_009.users)
 OR EXISTS(TABLE gyert_before_009.users EXCEPT ALL TABLE public.users)
 OR EXISTS(TABLE public.profiles EXCEPT ALL TABLE gyert_before_009.profiles)
 OR EXISTS(TABLE gyert_before_009.profiles EXCEPT ALL TABLE public.profiles)
 THEN RAISE EXCEPTION 'Profile snapshot mismatch'; END IF;
END $$;
ALTER TABLE users DROP CONSTRAINT users_username_check,
 ADD CONSTRAINT users_username_check CHECK(username='dev' OR username ~ '^[a-z][a-z0-9]{4,31}$');
ALTER TABLE profiles ADD COLUMN public_nickname boolean NOT NULL DEFAULT false;
CREATE TABLE provisioned_handles(handle text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
