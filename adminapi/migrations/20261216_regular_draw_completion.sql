-- Apply after the existing 20261215_draw_eligibility.sql migration.
ALTER TABLE public.draws ADD COLUMN IF NOT EXISTS required_contribution numeric(14,2);
ALTER TABLE public.draws ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE public.draws ADD COLUMN IF NOT EXISTS eligibility_snapshot jsonb;
ALTER TABLE public.draws ADD CONSTRAINT draw_required_contribution_positive CHECK (required_contribution IS NULL OR required_contribution > 0);
ALTER TABLE public.draws ADD CONSTRAINT draw_eligibility_snapshot_array CHECK (eligibility_snapshot IS NULL OR jsonb_typeof(eligibility_snapshot)='array');
CREATE UNIQUE INDEX IF NOT EXISTS draws_one_winner_per_group ON public.draws(group_id,winner_membership_id) WHERE status='completed' AND winner_membership_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS draws_due_regular_idx ON public.draws(draw_date,round_no) WHERE status='scheduled';
