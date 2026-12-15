-- Apply only after migration review and verified member identity enrollment.
ALTER TABLE public.draws ADD COLUMN IF NOT EXISTS payment_window_start timestamptz;
ALTER TABLE public.draws ADD COLUMN IF NOT EXISTS payment_deadline timestamptz;
ALTER TABLE public.draws ADD CONSTRAINT draw_payment_window_valid CHECK ((payment_window_start IS NULL AND payment_deadline IS NULL) OR (payment_window_start IS NOT NULL AND payment_deadline IS NOT NULL AND payment_window_start <= payment_deadline AND payment_deadline <= draw_date));
ALTER TABLE public.members ADD COLUMN IF NOT EXISTS auth_user_id text;
CREATE UNIQUE INDEX IF NOT EXISTS members_auth_user_id_unique ON public.members(auth_user_id) WHERE auth_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS draw_eligibility_payment_lookup ON public.payment_records(membership_id,payment_date) WHERE status='approved';
