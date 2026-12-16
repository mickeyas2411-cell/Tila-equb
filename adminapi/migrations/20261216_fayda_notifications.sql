
CREATE TABLE IF NOT EXISTS public.member_notifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 member_id uuid NOT NULL REFERENCES public.members(id),
 event_key text NOT NULL,
 title text NOT NULL, message text NOT NULL,
 destination text NOT NULL CHECK(destination IN ('myEqub','payments','draw')),
 created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz,
 UNIQUE(member_id,event_key)
);
CREATE INDEX IF NOT EXISTS member_notifications_member_created_idx ON public.member_notifications(member_id,created_at DESC);
CREATE TABLE IF NOT EXISTS public.member_push_subscriptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 member_id uuid NOT NULL REFERENCES public.members(id),
 endpoint text UNIQUE NOT NULL, p256dh text NOT NULL, auth text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.member_push_deliveries (
 notification_id uuid NOT NULL REFERENCES public.member_notifications(id) ON DELETE CASCADE,
 subscription_id uuid NOT NULL REFERENCES public.member_push_subscriptions(id) ON DELETE CASCADE,
 attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
 PRIMARY KEY(notification_id,subscription_id)
);
CREATE TABLE IF NOT EXISTS public.tilla_push_keys (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), public_key text NOT NULL, private_key text NOT NULL
);
CREATE TABLE IF NOT EXISTS public.member_fayda_verifications (
 member_id uuid PRIMARY KEY REFERENCES public.members(id),
 identity_hash text UNIQUE NOT NULL, verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.member_fayda_sessions (
 state_hash text PRIMARY KEY, member_id uuid NOT NULL REFERENCES public.members(id), nonce text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);
REVOKE ALL ON public.member_notifications,public.member_push_subscriptions,public.member_push_deliveries,public.tilla_push_keys,public.member_fayda_verifications,public.member_fayda_sessions FROM PUBLIC;
ALTER TABLE public.member_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_push_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tilla_push_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_fayda_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_fayda_sessions ENABLE ROW LEVEL SECURITY;
