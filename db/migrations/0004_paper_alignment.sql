-- Hiusa Fund — align the ledger with the organization's paper financial report:
--   * full chart of accounts (income categories, expenses, patronage, collectibles)
--   * categorised income receipts (fund_contributions)
--   * expenses, patronage distributions, collectibles + collectible payments
-- Existing journal lines keep their value; the old MEMBER_CAPITAL account is
-- re-labelled to MONTHLY_DUES_INCOME (contributions were dues receipts).

-- 1. Journal entry types: keep the original six, add the paper-aligned ones.
ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_entry_type_check;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_entry_type_check
  CHECK (entry_type IN (
    'contribution', 'loan_disbursement', 'payment', 'penalty_accrual', 'adjustment', 'void_reversal',
    'collectible_charge', 'collectible_payment', 'expense', 'patronage_distribution', 'opening_balance'
  ));

-- 2. Chart of accounts on journal lines.
ALTER TABLE journal_lines DROP CONSTRAINT journal_lines_account_check;
UPDATE journal_lines SET account = 'MONTHLY_DUES_INCOME' WHERE account = 'MEMBER_CAPITAL';
ALTER TABLE journal_lines ADD CONSTRAINT journal_lines_account_check
  CHECK (account IN (
    'CASH_ON_HAND', 'LOANS_RECEIVABLE', 'COLLECTIBLES',
    'BEGINNING_CAPITAL', 'ADJUSTMENT',
    'DONATIONS_INCOME', 'MONTHLY_DUES_INCOME', 'BAKA_INCOME', 'BABOY_INCOME', 'DISHWASHING_INCOME',
    'ABSENCE_PENALTY_INCOME', 'INTEREST_INCOME', 'PENALTY_INCOME', 'MEMBERSHIP_FEE_INCOME',
    'EXPENSES', 'PATRONAGE_DISTRIBUTED'
  ));

-- 3. Income receipts: categorise each receipt; a member is optional (donations
--    can come from non-members / general fund, recorded with payer_name).
ALTER TABLE fund_contributions
  ADD COLUMN category text NOT NULL DEFAULT 'monthly_dues',
  ADD COLUMN payer_name text,
  ADD COLUMN note text,
  ALTER COLUMN member_id DROP NOT NULL;

ALTER TABLE fund_contributions
  ADD CONSTRAINT fund_contributions_category_check
    CHECK (category IN (
      'donation', 'monthly_dues', 'baka_head', 'baboy_head', 'dishwashing',
      'absence_penalty', 'interest_income', 'penalty_income', 'membership_fee'
    )),
  ADD CONSTRAINT fund_contributions_source_check
    CHECK (member_id IS NOT NULL OR payer_name IS NOT NULL OR category IN ('donation', 'baka_head', 'baboy_head', 'dishwashing'));

CREATE INDEX fund_contributions_category_idx ON fund_contributions (category, received_on DESC);

-- 4. New document number sequences.
CREATE SEQUENCE expense_no_seq START 1;
CREATE SEQUENCE patronage_no_seq START 1;
CREATE SEQUENCE collectible_no_seq START 1;
CREATE SEQUENCE collectible_payment_no_seq START 1;

-- 5. Expenses (operating costs paid in cash; patronage is kept separate).
CREATE TABLE expenses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_no       text NOT NULL UNIQUE,
  category         text NOT NULL,
  description      text NOT NULL,
  amount_centavos  bigint NOT NULL CHECK (amount_centavos > 0),
  paid_on          date NOT NULL,
  method           text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'gcash', 'bank')),
  payee            text,
  reference        text,
  note             text,
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id),
  recorded_by      uuid NOT NULL REFERENCES users(id),
  idempotency_key  text,
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX expenses_idempotency_key_idx ON expenses (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX expenses_paid_on_idx ON expenses (paid_on DESC, created_at DESC);
CREATE INDEX expenses_category_idx ON expenses (category);
CREATE INDEX expenses_journal_entry_idx ON expenses (journal_entry_id);

-- 6. Patronage distributed to members.
CREATE TABLE patronage_distributions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  distribution_no  text NOT NULL UNIQUE,
  member_id        uuid NOT NULL REFERENCES members(id),
  amount_centavos  bigint NOT NULL CHECK (amount_centavos > 0),
  distributed_on   date NOT NULL,
  method           text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'gcash', 'bank')),
  reference        text,
  note             text,
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id),
  distributed_by   uuid NOT NULL REFERENCES users(id),
  idempotency_key  text,
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX patronage_distributions_idempotency_key_idx ON patronage_distributions (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX patronage_distributions_member_idx ON patronage_distributions (member_id);
CREATE INDEX patronage_distributions_date_idx ON patronage_distributions (distributed_on DESC, created_at DESC);
CREATE INDEX patronage_distributions_journal_entry_idx ON patronage_distributions (journal_entry_id);

-- 7. Collectibles: amounts owed to the fund by members (dues, absence
--    penalties, membership fees, interest receivable, loan penalties).
--    Charging posts Dr COLLECTIBLES / Cr <income account> — a receivable, not cash.
CREATE TABLE collectibles (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collectible_no   text NOT NULL UNIQUE,
  member_id        uuid NOT NULL REFERENCES members(id),
  category         text NOT NULL CHECK (category IN (
                     'donation', 'monthly_dues', 'baka_head', 'baboy_head', 'dishwashing',
                     'absence_penalty', 'interest_income', 'penalty_income', 'membership_fee'
                   )),
  description      text NOT NULL,
  amount_centavos  bigint NOT NULL CHECK (amount_centavos > 0),
  charged_on       date NOT NULL,
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id),
  created_by       uuid NOT NULL REFERENCES users(id),
  idempotency_key  text,
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX collectibles_idempotency_key_idx ON collectibles (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX collectibles_member_idx ON collectibles (member_id);
CREATE INDEX collectibles_charged_on_idx ON collectibles (charged_on DESC, created_at DESC);
CREATE INDEX collectibles_category_idx ON collectibles (category);
CREATE INDEX collectibles_journal_entry_idx ON collectibles (journal_entry_id);

-- 8. Collections against collectibles: Dr CASH_ON_HAND / Cr COLLECTIBLES.
CREATE TABLE collectible_payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no       text NOT NULL UNIQUE,
  collectible_id   uuid NOT NULL REFERENCES collectibles(id),
  amount_centavos  bigint NOT NULL CHECK (amount_centavos > 0),
  received_on      date NOT NULL,
  method           text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash', 'gcash', 'bank')),
  reference        text,
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id),
  received_by      uuid NOT NULL REFERENCES users(id),
  idempotency_key  text,
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX collectible_payments_idempotency_key_idx ON collectible_payments (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX collectible_payments_collectible_idx ON collectible_payments (collectible_id);
CREATE INDEX collectible_payments_date_idx ON collectible_payments (received_on DESC, created_at DESC);
CREATE INDEX collectible_payments_journal_entry_idx ON collectible_payments (journal_entry_id);

-- 9. At most one live opening-balance entry per fund.
CREATE UNIQUE INDEX journal_entries_opening_balance_idx
  ON journal_entries ((entry_type))
  WHERE entry_type = 'opening_balance' AND voided_at IS NULL;
