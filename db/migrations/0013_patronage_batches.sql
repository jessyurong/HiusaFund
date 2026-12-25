-- Patronage batches: a period worksheet that splits a declared pool across
-- members in proportion to the loan interest they paid during the period.
-- Existing automatic loan-completion refunds and manual entries stay as-is.
CREATE SEQUENCE patronage_batch_no_seq START 1;

CREATE TABLE patronage_batches (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_no             text NOT NULL UNIQUE,
  period_start         date NOT NULL,
  period_end           date NOT NULL,
  pool_centavos        bigint NOT NULL CHECK (pool_centavos > 0),
  basis                text NOT NULL DEFAULT 'interest_paid'
    CHECK (basis IN ('interest_paid')),
  total_basis_centavos bigint NOT NULL CHECK (total_basis_centavos > 0),
  distributed_on       date NOT NULL,
  method               text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'gcash', 'bank')),
  reference            text,
  note                 text,
  journal_entry_id     uuid NOT NULL REFERENCES journal_entries(id),
  created_by           uuid NOT NULL REFERENCES users(id),
  idempotency_key      text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (period_start <= period_end)
);
CREATE UNIQUE INDEX patronage_batches_idempotency_key_idx
  ON patronage_batches (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX patronage_batches_period_idx ON patronage_batches (period_start, period_end);
CREATE INDEX patronage_batches_date_idx ON patronage_batches (distributed_on DESC, created_at DESC);
CREATE INDEX patronage_batches_journal_entry_idx ON patronage_batches (journal_entry_id);

ALTER TABLE patronage_batches ENABLE ROW LEVEL SECURITY;

ALTER TABLE patronage_distributions
  ADD COLUMN batch_id uuid REFERENCES patronage_batches(id),
  ADD COLUMN basis_centavos bigint;

ALTER TABLE patronage_distributions DROP CONSTRAINT patronage_distributions_source_check;
ALTER TABLE patronage_distributions
  ADD CONSTRAINT patronage_distributions_source_check
    CHECK (source IN ('manual', 'loan_completion', 'batch'));

ALTER TABLE patronage_distributions DROP CONSTRAINT patronage_distributions_source_fields_check;
ALTER TABLE patronage_distributions
  ADD CONSTRAINT patronage_distributions_source_fields_check CHECK (
    (source = 'manual'
      AND loan_id IS NULL
      AND batch_id IS NULL
      AND patronage_rate_pct IS NULL
      AND interest_base_centavos IS NULL
      AND on_time IS NULL
      AND basis_centavos IS NULL)
    OR
    (source = 'loan_completion'
      AND loan_id IS NOT NULL
      AND batch_id IS NULL
      AND patronage_rate_pct IN (50, 25)
      AND interest_base_centavos IS NOT NULL
      AND interest_base_centavos >= 0
      AND on_time IS NOT NULL
      AND basis_centavos IS NULL)
    OR
    (source = 'batch'
      AND loan_id IS NULL
      AND batch_id IS NOT NULL
      AND patronage_rate_pct IS NULL
      AND interest_base_centavos IS NULL
      AND on_time IS NULL
      AND basis_centavos IS NOT NULL
      AND basis_centavos > 0)
  );

CREATE UNIQUE INDEX patronage_distributions_batch_member_idx
  ON patronage_distributions (batch_id, member_id) WHERE batch_id IS NOT NULL;
CREATE INDEX patronage_distributions_batch_idx ON patronage_distributions (batch_id);
