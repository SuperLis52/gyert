-- Keep the existing UUID primary keys and all relationships intact. Numbers
-- survive account deletion (users is retained, identities is removed).
LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE;
CREATE SCHEMA gyert_before_007;
REVOKE ALL ON SCHEMA gyert_before_007 FROM PUBLIC;
CREATE TABLE gyert_before_007.users AS TABLE public.users;
REVOKE ALL ON TABLE gyert_before_007.users FROM PUBLIC;
DO $$ BEGIN IF EXISTS(TABLE public.users EXCEPT ALL TABLE gyert_before_007.users) OR EXISTS(TABLE gyert_before_007.users EXCEPT ALL TABLE public.users) THEN RAISE EXCEPTION 'Snapshot mismatch'; END IF; END $$;
CREATE TABLE public.account_numbers (
  user_id uuid PRIMARY KEY REFERENCES public.users(id),
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE NOT NULL
);
INSERT INTO public.account_numbers(user_id)
  SELECT id FROM public.users ORDER BY created_at,id;

CREATE FUNCTION public.assign_account_number() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.account_numbers(user_id) VALUES (NEW.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER gyert_account_number AFTER INSERT ON public.users
FOR EACH ROW EXECUTE FUNCTION public.assign_account_number();
