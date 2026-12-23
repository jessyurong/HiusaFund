-- Idempotency keys to block duplicate submissions on money-moving endpoints.

ALTER TABLE loans ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX loans_idempotency_key_idx
  ON loans (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE payments ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX payments_idempotency_key_idx
  ON payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE fund_contributions ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX fund_contributions_idempotency_key_idx
  ON fund_contributions (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
