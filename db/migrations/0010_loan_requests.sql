-- HiusaFund — Loan Requests and Approval workflow.
-- Officers file a loan request for a member; the president or super admin
-- approves or rejects it. This is a decision record only: submitting or
-- approving a request never posts a journal entry, creates a loan, or moves
-- fund cash. The treasurer still issues the actual loan from the Loans page.
-- The earlier load_requests table is left in place so its history is not lost.

CREATE SEQUENCE loan_request_no_seq START 1;

CREATE TABLE loan_requests (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no           text NOT NULL UNIQUE,
  requester_user_id    uuid NOT NULL REFERENCES users(id),
  requester_name       text NOT NULL,
  member_id            uuid NOT NULL REFERENCES members(id),
  loan_amount_centavos bigint NOT NULL CHECK (loan_amount_centavos > 0),
  term_months          integer NOT NULL CHECK (term_months BETWEEN 1 AND 60),
  purpose              text NOT NULL,
  remarks              text,
  request_date         date NOT NULL,
  status               text NOT NULL DEFAULT 'PENDING'
                       CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  approver_user_id     uuid REFERENCES users(id),
  approved_on          date,
  approved_at          timestamptz,
  rejection_reason     text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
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

CREATE INDEX loan_requests_requester_idx ON loan_requests (requester_user_id);
CREATE INDEX loan_requests_member_idx ON loan_requests (member_id);
CREATE INDEX loan_requests_status_idx ON loan_requests (status);
CREATE INDEX loan_requests_approver_idx ON loan_requests (approver_user_id);
CREATE INDEX loan_requests_created_idx ON loan_requests (created_at DESC);

-- Match the Supabase lockdown: enable RLS with no public policies.
ALTER TABLE loan_requests ENABLE ROW LEVEL SECURITY;
