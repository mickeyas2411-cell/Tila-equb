BEGIN;
ALTER TABLE public.admin_users ALTER COLUMN auth_user_id DROP NOT NULL, ALTER COLUMN email DROP NOT NULL;
ALTER TABLE public.admin_users ADD CONSTRAINT admin_users_identity_type_check CHECK ((auth_user_id IS NOT NULL AND email IS NOT NULL) OR (role='main_admin' AND auth_user_id IS NULL AND email IS NULL AND username IS NOT NULL));
CREATE TABLE public.admin_local_credentials (
 admin_id uuid PRIMARY KEY REFERENCES public.admin_users(id) ON DELETE CASCADE,
 password_hash text NOT NULL,
 failed_attempts integer NOT NULL DEFAULT 0 CHECK(failed_attempts>=0),
 locked_until timestamptz,
 changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.admin_local_sessions (
 token_hash text PRIMARY KEY CHECK(length(token_hash)=64),
 admin_id uuid NOT NULL REFERENCES public.admin_local_credentials(admin_id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL
);
CREATE INDEX admin_local_sessions_admin_idx ON public.admin_local_sessions(admin_id);
ALTER TABLE public.admin_local_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_local_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_local_credentials,public.admin_local_sessions FROM PUBLIC;
COMMIT;
