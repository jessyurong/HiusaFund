-- Loan requests can now be fulfilled by an issued loan, and loans can carry a
-- request reference or an explicit exception reason (no plain manual loans).
ALTER TABLE loan_requests
  ADD COLUMN loan_id uuid REFERENCES loans(id);

ALTER TABLE loans
  ADD COLUMN loan_request_id uuid REFERENCES loan_requests(id),
  ADD COLUMN issued_by uuid REFERENCES users(id),
  ADD COLUMN issued_at timestamptz,
  ADD COLUMN exception_reason text;

-- One loan per request, and one request per loan.
CREATE UNIQUE INDEX loans_loan_request_id_idx
  ON loans (loan_request_id)
  WHERE loan_request_id IS NOT NULL;

CREATE UNIQUE INDEX loan_requests_loan_id_idx
  ON loan_requests (loan_id)
  WHERE loan_id IS NOT NULL;

-- Replace any status check with a state check that knows about FULFILLED.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'loan_requests'::regclass
       AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE loan_requests DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE loan_requests
  ADD CONSTRAINT loan_requests_state_check CHECK (
    (status = 'PENDING'
      AND approver_user_id IS NULL
      AND approved_on IS NULL
      AND approved_at IS NULL
      AND rejection_reason IS NULL
      AND loan_id IS NULL)
    OR
    (status = 'APPROVED'
      AND approver_user_id IS NOT NULL
      AND approved_on IS NOT NULL
      AND approved_at IS NOT NULL
      AND rejection_reason IS NULL
      AND loan_id IS NULL)
    OR
    (status = 'REJECTED'
      AND approver_user_id IS NOT NULL
      AND approved_on IS NOT NULL
      AND approved_at IS NOT NULL
      AND rejection_reason IS NOT NULL
      AND btrim(rejection_reason) <> ''
      AND loan_id IS NULL)
    OR
    (status = 'FULFILLED'
      AND approver_user_id IS NOT NULL
      AND approved_on IS NOT NULL
      AND approved_at IS NOT NULL
      AND rejection_reason IS NULL
      AND loan_id IS NOT NULL)
  );

-- A loan is either request-backed or exception-backed; legacy loans may be null on both.
ALTER TABLE loans
  ADD CONSTRAINT loans_request_or_exception_check
  CHECK (loan_request_id IS NULL OR exception_reason IS NULL);