ALTER TABLE public.equb_groups ADD COLUMN IF NOT EXISTS max_shares_per_member integer NOT NULL DEFAULT 1 CHECK(max_shares_per_member BETWEEN 1 AND 10000);

ALTER TABLE public.equb_groups ADD COLUMN IF NOT EXISTS started_at timestamptz;

UPDATE public.equb_groups SET started_at=(start_date::timestamp AT TIME ZONE 'Africa/Addis_Ababa') WHERE status IN ('active','completed') AND started_at IS NULL AND start_date IS NOT NULL;

ALTER TABLE public.equb_memberships ADD COLUMN IF NOT EXISTS share_no bigint;

WITH numbered AS (SELECT id,row_number() OVER(PARTITION BY group_id ORDER BY joined_at,id) AS n FROM public.equb_memberships) UPDATE public.equb_memberships m SET share_no=numbered.n FROM numbered WHERE m.id=numbered.id AND m.share_no IS NULL;

ALTER TABLE public.equb_memberships ALTER COLUMN share_no SET NOT NULL;

ALTER TABLE public.equb_memberships ADD CONSTRAINT equb_memberships_group_share_no_key UNIQUE(group_id,share_no);

ALTER TABLE public.equb_memberships ADD CONSTRAINT equb_memberships_share_no_positive CHECK(share_no>0);

CREATE INDEX IF NOT EXISTS equb_memberships_member_group_idx ON public.equb_memberships(member_id,group_id,status);

CREATE OR REPLACE FUNCTION public.assign_equb_share_no() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.share_no IS NULL THEN PERFORM id FROM public.equb_groups WHERE id=NEW.group_id FOR UPDATE; SELECT COALESCE(MAX(share_no),0)+1 INTO NEW.share_no FROM public.equb_memberships WHERE group_id=NEW.group_id; END IF; RETURN NEW; END; $$;

CREATE TRIGGER equb_assign_share_no BEFORE INSERT ON public.equb_memberships FOR EACH ROW EXECUTE FUNCTION public.assign_equb_share_no();

ALTER TABLE public.equb_memberships DROP CONSTRAINT equb_memberships_member_id_group_id_key;
