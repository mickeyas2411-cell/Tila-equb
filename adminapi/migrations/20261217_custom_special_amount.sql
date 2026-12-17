CREATE TABLE IF NOT EXISTS tilla_payment.special_custom_settings (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), min_daily numeric(14,2) NOT NULL CHECK(min_daily>0), max_daily numeric(14,2) NOT NULL CHECK(max_daily>=min_daily AND max_daily*105<=999999999999.99), version uuid NOT NULL DEFAULT gen_random_uuid(), updated_by uuid NOT NULL REFERENCES public.admin_users(id), updated_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON tilla_payment.special_custom_settings FROM PUBLIC;
ALTER TABLE public.special_equb_enrollments ALTER COLUMN plan_id DROP NOT NULL;
ALTER TABLE public.special_equb_enrollments ADD CONSTRAINT special_custom_snapshot_check CHECK (plan_id IS NOT NULL OR (payout_amount=daily_amount*100 AND daily_amount*105<=999999999999.99));
CREATE UNIQUE INDEX IF NOT EXISTS special_one_open_per_custom_amount ON public.special_equb_enrollments(member_id,daily_amount) WHERE plan_id IS NULL AND status IN ('awaiting_payment','active','received');
