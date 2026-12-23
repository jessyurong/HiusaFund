-- Hiusa Fund — initial schema
-- Conventions:
--   * money  : bigint *_centavos (never floats)
--   * dates  : date columns are Asia/Manila calendar dates; timestamptz are UTC instants
--   * nothing financial is ever deleted — only voided with a reason

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Auth
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  display_name  text NOT NULL,
  role          text NOT NULL CHECK (role IN ('treasurer', 'auditor')),
  is_active     boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower ON users (lower(email));

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   text NOT NULL UNIQUE,
  user_id      uuid NOT NULL REFERENCES users(id),
  expires_at   timestamptz NOT NULL,
  ip           text,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- ---------------------------------------------------------------------------
-- Human-readable number sequences (race-safe)
-- ---------------------------------------------------------------------------

CREATE SEQUENCE member_no_seq       START 1;
CREATE SEQUENCE loan_no_seq         START 1;
CREATE SEQUENCE payment_no_seq      START 1;
CREATE SEQUENCE contribution_no_seq START 1;
CREATE SEQUENCE entry_no_seq        START 1;

-- ---------------------------------------------------------------------------
-- Members
-- ---------------------------------------------------------------------------

CREATE TABLE members (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_no  text NOT NULL UNIQUE,
  full_name  text NOT NULL,
  phone      text,
  address    text,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  joined_on  date NOT NULL,
  notes      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX members_name_idx ON members (lower(full_name));
CREATE INDEX members_status_idx ON members (status);

-- ---------------------------------------------------------------------------
-- Settings — append-only versions. Loans snapshot the row they were issued
-- under, so editing settings never changes existing loans.
-- ---------------------------------------------------------------------------

CREATE TABLE settings (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from     date NOT NULL,
  interest_rate_pct  numeric(6,3) NOT NULL CHECK (interest_rate_pct >= 0),
  penalty_rate_pct   numeric(6,3) NOT NULL CHECK (penalty_rate_pct >= 0),
  grace_days         integer NOT NULL DEFAULT 0 CHECK (grace_days >= 0),
  max_loan_centavos  bigint NOT NULL CHECK (max_loan_centavos > 0),
  note               text,
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX settings_effective_from_key ON settings (effective_from);

-- ---------------------------------------------------------------------------
-- Double-entry journal (all financial reports derive from this)
-- ---------------------------------------------------------------------------

CREATE TABLE journal_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_no       text NOT NULL UNIQUE,
  entry_type     text NOT NULL CHECK (entry_type IN (
                   'contribution', 'loan_disbursement', 'payment',
                   'penalty_accrual', 'adjustment', 'void_reversal')),
  occurred_on    date NOT NULL,
  memo           text,
  reference_type text,
  reference_id   uuid,
  voided_at      timestamptz,
  voided_by      uuid REFERENCES users(id),
  void_reason    text,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX journal_entries_occurred_idx ON journal_entries (occurred_on, entry_type);
CREATE INDEX journal_entries_ref_idx ON journal_entries (reference_type, reference_id);

CREATE TABLE journal_lines (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_entry_id  uuid NOT NULL REFERENCES journal_entries(id),
  account           text NOT NULL CHECK (account IN (
                      'CASH_ON_HAND', 'LOANS_RECEIVABLE', 'INTEREST_INCOME',
                      'PENALTY_INCOME', 'MEMBER_CAPITAL', 'ADJUSTMENT')),
  debit_centavos    bigint NOT NULL DEFAULT 0 CHECK (debit_centavos >= 0),
  credit_centavos   bigint NOT NULL DEFAULT 0 CHECK (credit_centavos >= 0),
  CHECK (debit_centavos = 0 OR credit_centavos = 0)
);
CREATE INDEX journal_lines_entry_idx ON journal_lines (journal_entry_id);
CREATE INDEX journal_lines_account_idx ON journal_lines (account);

-- ---------------------------------------------------------------------------
-- Contributions into the revolving fund
-- ---------------------------------------------------------------------------

CREATE TABLE fund_contributions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contribution_no  text NOT NULL UNIQUE,
  member_id        uuid NOT NULL REFERENCES members(id),
  amount_centavos  bigint NOT NULL CHECK (amount_centavos > 0),
  received_on      date NOT NULL,
  method           text NOT NULL CHECK (method IN ('cash', 'gcash', 'bank')),
  reference        text,
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id),
  received_by      uuid NOT NULL REFERENCES users(id),
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fund_contributions_member_idx ON fund_contributions (member_id);
CREATE INDEX fund_contributions_received_idx ON fund_contributions (received_on);

-- ---------------------------------------------------------------------------
-- Loans (schema now; endpoints come in the next phase)
-- ---------------------------------------------------------------------------

CREATE TABLE loans (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_no                     text NOT NULL UNIQUE,
  member_id                   uuid NOT NULL REFERENCES members(id),
  principal_centavos          bigint NOT NULL CHECK (principal_centavos > 0),
  purpose                     text,
  term_months                 integer NOT NULL CHECK (term_months > 0),
  settings_id                 uuid NOT NULL REFERENCES settings(id),
  interest_rate_pct           numeric(6,3) NOT NULL CHECK (interest_rate_pct >= 0),
  interest_centavos           bigint NOT NULL CHECK (interest_centavos >= 0),
  max_loan_at_approval        bigint NOT NULL,
  outstanding_principal_centavos bigint NOT NULL DEFAULT 0 CHECK (outstanding_principal_centavos >= 0),
  outstanding_interest_centavos  bigint NOT NULL DEFAULT 0 CHECK (outstanding_interest_centavos >= 0),
  outstanding_penalty_centavos   bigint NOT NULL DEFAULT 0 CHECK (outstanding_penalty_centavos >= 0),
  total_paid_centavos         bigint NOT NULL DEFAULT 0 CHECK (total_paid_centavos >= 0),
  status                      text NOT NULL DEFAULT 'pending' CHECK (status IN (
                                'pending', 'approved', 'active', 'fully_paid',
                                'rejected', 'voided')),
  applied_on                  date NOT NULL,
  issued_on                   date,
  maturity_on                 date,
  approved_by                 uuid REFERENCES users(id),
  approved_at                 timestamptz,
  voided_at                   timestamptz,
  voided_by                   uuid REFERENCES users(id),
  void_reason                 text,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loans_member_idx ON loans (member_id);
CREATE INDEX loans_status_idx ON loans (status);
CREATE INDEX loans_applied_idx ON loans (applied_on);

CREATE TABLE loan_schedule (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id                uuid NOT NULL REFERENCES loans(id),
  installment_no         integer NOT NULL CHECK (installment_no > 0),
  due_on                 date NOT NULL,
  principal_centavos     bigint NOT NULL CHECK (principal_centavos >= 0),
  interest_centavos      bigint NOT NULL CHECK (interest_centavos >= 0),
  penalty_centavos       bigint NOT NULL DEFAULT 0 CHECK (penalty_centavos >= 0),
  paid_principal_centavos  bigint NOT NULL DEFAULT 0 CHECK (paid_principal_centavos >= 0),
  paid_interest_centavos   bigint NOT NULL DEFAULT 0 CHECK (paid_interest_centavos >= 0),
  paid_penalty_centavos    bigint NOT NULL DEFAULT 0 CHECK (paid_penalty_centavos >= 0),
  settled_at             timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (loan_id, installment_no)
);
CREATE INDEX loan_schedule_due_idx ON loan_schedule (due_on);

-- ---------------------------------------------------------------------------
-- Payments against loans
-- ---------------------------------------------------------------------------

CREATE TABLE payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no       text NOT NULL UNIQUE,
  loan_id          uuid NOT NULL REFERENCES loans(id),
  member_id        uuid NOT NULL REFERENCES members(id),
  amount_centavos  bigint NOT NULL CHECK (amount_centavos > 0),
  received_on      date NOT NULL,
  method           text NOT NULL CHECK (method IN ('cash', 'gcash', 'bank')),
  reference        text,
  allocation       jsonb NOT NULL,
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id),
  received_by      uuid NOT NULL REFERENCES users(id),
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_loan_idx ON payments (loan_id);
CREATE INDEX payments_member_idx ON payments (member_id);
CREATE INDEX payments_received_idx ON payments (received_on);

-- ---------------------------------------------------------------------------
-- Audit log — who did what and when (written in the same tx as the change)
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES users(id),
  actor_label   text,
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     uuid,
  before        jsonb,
  after         jsonb,
  ip            text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id);
CREATE INDEX audit_log_actor_idx ON audit_log (actor_user_id);
