CREATE TABLE IF NOT EXISTS special_equb_enrollments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), member_id uuid NOT NULL REFERENCES members(id), plan_id uuid NOT NULL REFERENCES equb_plans(id),
 plan_name text NOT NULL, daily_amount numeric(14,2) NOT NULL CHECK (daily_amount>0), payout_amount numeric(14,2) NOT NULL CHECK(payout_amount>0),
 total_days integer NOT NULL DEFAULT 105 CHECK(total_days=105), payout_day integer NOT NULL DEFAULT 45 CHECK(payout_day=45),
 agreement_version text NOT NULL, agreement jsonb NOT NULL, accepted_at timestamptz NOT NULL DEFAULT now(),
 start_date date, started_at timestamptz, received_at timestamptz, received_by uuid REFERENCES admin_users(id), receipt_reference text UNIQUE,
 status text NOT NULL DEFAULT 'awaiting_payment' CHECK(status IN ('awaiting_payment','active','received','completed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((start_date IS NULL)=(started_at IS NULL)), CHECK((received_at IS NULL)=(received_by IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS special_one_open_per_plan ON special_equb_enrollments(member_id,plan_id) WHERE status IN ('awaiting_payment','active','received');

CREATE TABLE IF NOT EXISTS special_equb_payments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), enrollment_id uuid NOT NULL REFERENCES special_equb_enrollments(id),
 amount numeric(14,2) NOT NULL CHECK(amount>0), reference_no text NOT NULL UNIQUE, payment_method text NOT NULL CHECK(payment_method IN ('cash','bank_transfer','mobile_money','other')),
 payment_date timestamptz NOT NULL, recorded_by uuid NOT NULL REFERENCES admin_users(id), created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS special_payments_enrollment_idx ON special_equb_payments(enrollment_id,payment_date);

CREATE TABLE IF NOT EXISTS special_equb_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), enrollment_id uuid NOT NULL REFERENCES special_equb_enrollments(id), document_type text NOT NULL CHECK(document_type IN ('cheque','vehicle_libre','property_map')),
 storage_key text NOT NULL UNIQUE, content_type text NOT NULL CHECK(content_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
 size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 8388608),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 uploaded_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz, reviewed_by uuid REFERENCES admin_users(id), review_note text
);

CREATE UNIQUE INDEX IF NOT EXISTS special_one_review_document ON special_equb_documents(enrollment_id) WHERE status IN ('pending','approved');

CREATE OR REPLACE VIEW special_equb_summary AS SELECT e.*, COALESCE(p.paid,0)::numeric(14,2) AS paid,
 (e.daily_amount*e.total_days)::numeric(14,2) AS total_amount,
 (e.daily_amount*e.payout_day)::numeric(14,2) AS before_payout,
 GREATEST(0, (e.daily_amount*e.total_days)-COALESCE(p.paid,0))::numeric(14,2) AS remaining,
 CASE WHEN e.start_date IS NULL THEN 0 ELSE GREATEST(1,LEAST(e.total_days,((now() AT TIME ZONE 'Africa/Addis_Ababa')::date-e.start_date)+1)) END AS day_no,
 CASE WHEN e.start_date IS NULL THEN NULL ELSE e.start_date+(e.payout_day-1) END AS payout_date,
 CASE WHEN e.start_date IS NULL THEN NULL ELSE e.start_date+(e.total_days-1) END AS finish_date,
 d.id AS document_id,d.document_type,d.status AS document_status,d.review_note,
 (e.start_date IS NOT NULL AND (now() AT TIME ZONE 'Africa/Addis_Ababa')::date>=e.start_date+(e.payout_day-1) AND COALESCE(p.paid,0)>=e.daily_amount*e.payout_day AND d.status='approved' AND e.status='active') AS ready_for_office
 FROM special_equb_enrollments e LEFT JOIN LATERAL (SELECT sum(amount) AS paid FROM special_equb_payments WHERE enrollment_id=e.id) p ON true LEFT JOIN LATERAL (SELECT id,document_type,status,review_note FROM special_equb_documents WHERE enrollment_id=e.id ORDER BY uploaded_at DESC,id DESC LIMIT 1) d ON true;

REVOKE ALL ON special_equb_enrollments,special_equb_payments,special_equb_documents,special_equb_summary FROM PUBLIC;
