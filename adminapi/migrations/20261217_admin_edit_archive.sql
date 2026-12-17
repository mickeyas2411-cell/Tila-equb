BEGIN;
ALTER TABLE public.admin_users ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by uuid REFERENCES public.admin_users(id) ON DELETE RESTRICT;
ALTER TABLE public.admin_users ADD CONSTRAINT admin_users_deleted_state_check CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND is_active=false AND role IN ('main_admin','sub_admin')));
CREATE FUNCTION public.prevent_deleted_admin_parent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE parent_deleted timestamptz; BEGIN IF NEW.parent_admin_id IS NOT NULL THEN SELECT deleted_at INTO parent_deleted FROM public.admin_users WHERE id=NEW.parent_admin_id FOR SHARE; IF parent_deleted IS NOT NULL THEN RAISE EXCEPTION 'Cannot assign a Sub Admin to a deleted admin' USING ERRCODE='23514'; END IF; END IF; RETURN NEW; END; $$;
CREATE TRIGGER admin_users_parent_not_deleted BEFORE INSERT OR UPDATE OF parent_admin_id ON public.admin_users FOR EACH ROW EXECUTE FUNCTION public.prevent_deleted_admin_parent();
COMMIT;
