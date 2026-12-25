-- Patronage cash refunds earned when a member fully pays a loan:
--   50% of the loan's total interest if fully paid strictly before its due date,
--   25% if fully paid on or after the due date.
-- Auto payouts are linked to the loan that earned them; manual distributions
-- keep source = 'manual' and no loan link.
ALTER TABLE patronage_distributions
  ADD COLUMN loan_id uuid REFERENCES loans(id),
  ADD COLUMN source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'loan_completion')),
  ADD COLUMN patronage_rate_pct numeric(6,3),
  ADD COLUMN interest_base_centavos bigint,
  ADD COLUMN on_time boolean,
  ADD CONSTRAINT patronage_distributions_source_fields_check CHECK (
    (source = 'manual'
      AND loan_id IS NULL
      AND patronage_rate_pct IS NULL
      AND interest_base_centavos IS NULL
      AND on_time IS NULL)
    OR
    (source = 'loan_completion'
      AND loan_id IS NOT NULL
      AND patronage_rate_pct IN (50, 25)
      AND interest_base_centavos IS NOT NULL
      AND interest_base_centavos >= 0
      AND on_time IS NOT NULL)
  );

-- A loan can earn at most one patronage payout.
CREATE UNIQUE INDEX patronage_distributions_loan_id_idx
  ON patronage_distributions (loan_id)
  WHERE loan_id IS NOT NULL;
CREATE INDEX patronage_distributions_source_idx ON patronage_distributions (source);
