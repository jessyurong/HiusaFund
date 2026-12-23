-- HiusaFund — Load Requests and Approval workflow.
-- Adds the president staff role and stores load requests separately from the
-- cashbook: submitting or approving a request never posts a journal entry or
-- deducts fund cash. Actual disbursement must be recorded through the normal
-- financial workflow.

-- Extend the users role constraint with the president role.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'users'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('treasurer', 'secretary', 'president', 'auditor', 'super_admin'));

CREATE SEQUENCE load_request_no_seq START 1;

CREATE TABLE load_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no          text NOT NULL UNIQUE,
  requester_user_id   uuid NOT NULL REFERENCES users(id),
  requester_name      text NOT NULL,
  mobile_number       text NOT NULL,
  network_provider    text NOT NULL,
  load_amount_centavos bigint NOT NULL CHECK (load_amount_centavos > 0),
  purpose             text NOT NULL,
  remarks             text,
  request_date        date NOT NULL,
  status              text NOT NULL DEFAULT 'PENDING'
                       CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  approver_user_id    uuid REFERENCES users(id),
  approved_on         date,
  approved_at         timestamptz,
  rejection_reason    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (approver_user_id IS NULL OR approver_user_id <> requester_user_id),
  CHECK (
    (status = 'PENDING'
      AND approver_user_id IS NULL
      AND approved_on IS NULL
      AND approved_at IS NULL
      AND rejection_reason IS NULL)
    OR (status = 'APPROVED'
      AND approver_user_id IS NOT NULL
      AND approved_on IS NOT NULL
      AND approved_at IS NOT NULL
      AND rejection_reason IS NULL)
    OR (status = 'REJECTED'
      AND approver_user_id IS NOT NULL
      AND approved_on IS NOT NULL
      AND approved_at IS NOT NULL
      AND rejection_reason IS NOT NULL
      AND btrim(rejection_reason) <> '')
  )
);

CREATE INDEX load_requests_requester_idx ON load_requests (requester_user_id);
CREATE INDEX load_requests_status_idx ON load_requests (status);
CREATE INDEX load_requests_approver_idx ON load_requests (approver_user_id);
CREATE INDEX load_requests_created_idx ON load_requests (created_at DESC);

-- Match the Supabase lockdown: enable RLS with no public policies.
ALTER TABLE load_requests ENABLE ROW LEVEL SECURITY;
