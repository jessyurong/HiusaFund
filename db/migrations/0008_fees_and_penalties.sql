-- Hiusa Fund — membership fee, monthly dues, absence penalty, and new-member rule.
-- Settings stay append-only; existing rows receive the new defaults in place.

ALTER TABLE settings
  ADD COLUMN membership_fee_centavos bigint NOT NULL DEFAULT 2500
    CHECK (membership_fee_centavos >= 0),
  ADD COLUMN monthly_dues_centavos bigint NOT NULL DEFAULT 2500
    CHECK (monthly_dues_centavos >= 0),
  ADD COLUMN monthly_dues_due_day integer NOT NULL DEFAULT 1
    CHECK (monthly_dues_due_day BETWEEN 1 AND 28),
  ADD COLUMN absence_penalty_centavos bigint NOT NULL DEFAULT 5000
    CHECK (absence_penalty_centavos >= 0),
  ADD COLUMN new_member_required_meetings integer NOT NULL DEFAULT 3
    CHECK (new_member_required_meetings BETWEEN 0 AND 24);

-- Set the active penalty rate to the agreed 10% per month on existing databases.
UPDATE settings
   SET penalty_rate_pct = 10
 WHERE id = (
   SELECT id FROM settings
    ORDER BY effective_from DESC, created_at DESC, id DESC
    LIMIT 1
 )
   AND penalty_rate_pct < 10;

-- Automatic collectible sources + period/meeting references for idempotency.
ALTER TABLE collectibles
  ADD COLUMN source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'membership_fee', 'monthly_dues', 'absence_penalty')),
  ADD COLUMN period_month text
    CHECK (period_month IS NULL OR period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  ADD COLUMN source_ref uuid;

CREATE UNIQUE INDEX collectibles_membership_fee_once_idx
  ON collectibles (member_id)
  WHERE category = 'membership_fee' AND source = 'membership_fee' AND voided_at IS NULL;

CREATE UNIQUE INDEX collectibles_absence_penalty_once_idx
  ON collectibles (member_id, source_ref)
  WHERE category = 'absence_penalty' AND source = 'absence_penalty'
    AND source_ref IS NOT NULL AND voided_at IS NULL;

CREATE UNIQUE INDEX collectibles_monthly_dues_once_idx
  ON collectibles (member_id, period_month)
  WHERE category = 'monthly_dues' AND source = 'monthly_dues'
    AND period_month IS NOT NULL AND voided_at IS NULL;
