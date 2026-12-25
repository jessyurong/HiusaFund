-- HiusaFund full schema for Supabase (paste in Supabase SQL Editor)
-- Generated from db/migrations/*.sql — do not edit by hand.
BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  filename   text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- ===================== db/migrations/0001_init.sql =====================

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

-- ===================== db/migrations/0002_idempotency.sql =====================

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

-- ===================== db/migrations/0003_attendance.sql =====================

-- Hiusa Fund — meeting attendance + configurable loan eligibility rules

-- Settings are append-only versions. The attendance rule fields live on each
-- version so historical snapshots stay intact and treasurers can tune rules.
ALTER TABLE settings
  ADD COLUMN attendance_required_count integer NOT NULL DEFAULT 4,
  ADD COLUMN attendance_window_size    integer NOT NULL DEFAULT 5,
  ADD COLUMN count_late_as_present     boolean NOT NULL DEFAULT false,
  ADD COLUMN count_excused_as_present  boolean NOT NULL DEFAULT false;

ALTER TABLE settings
  ADD CONSTRAINT settings_attendance_window_check
    CHECK (attendance_window_size BETWEEN 1 AND 24),
  ADD CONSTRAINT settings_attendance_required_check
    CHECK (attendance_required_count >= 1 AND attendance_required_count <= attendance_window_size);

-- Multiple saved versions may share an effective date; the latest saved row
-- wins. Keep an index for effective-date lookups.
DROP INDEX IF EXISTS settings_effective_from_key;
CREATE INDEX settings_effective_from_idx ON settings (effective_from, created_at DESC);

-- Monthly meetings (or any meeting date the treasurer records).
CREATE TABLE meetings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_date date NOT NULL UNIQUE,
  title        text NOT NULL DEFAULT 'Monthly meeting',
  notes        text,
  created_by   uuid REFERENCES users(id),
  updated_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meetings_date_idx ON meetings (meeting_date DESC);

-- One attendance row per member per meeting. Missing rows are treated as absent
-- when computing eligibility; clearing a row removes the record.
CREATE TABLE attendance_records (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id  uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  member_id   uuid NOT NULL REFERENCES members(id),
  status      text NOT NULL CHECK (status IN ('present', 'late', 'absent', 'excused')),
  note        text,
  recorded_by uuid REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (meeting_id, member_id)
);
CREATE INDEX attendance_records_member_idx ON attendance_records (member_id);
CREATE INDEX attendance_records_meeting_idx ON attendance_records (meeting_id);

-- ===================== db/migrations/0004_paper_alignment.sql =====================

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

-- ===================== db/migrations/0005_rls_lockdown.sql =====================

-- Supabase hardening: enable Row Level Security on every table.
-- No public policies are created. Direct Postgres connections (DATABASE_URL,
-- server-side only) continue to work; Supabase anon/authenticated API roles
-- get no access.

DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT tablename
      FROM pg_tables
     WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- Explicit list (documents intent; safe to re-run).
ALTER TABLE IF EXISTS public.users                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.sessions               ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.members                ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.settings               ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.journal_entries        ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.journal_lines          ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.fund_contributions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.loans                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.loan_schedule          ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.payments               ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.audit_log              ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.meetings               ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.attendance_records     ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.expenses               ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.patronage_distributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.collectibles           ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.collectible_payments   ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.schema_migrations      ENABLE ROW LEVEL SECURITY;

-- ===================== db/migrations/0006_username_super_admin.sql =====================

-- Usernames for username/password login, plus a super_admin role.

ALTER TABLE users ADD COLUMN IF NOT EXISTS username text;

-- Backfill usernames from the email local part (deduplicated deterministically).
-- The legacy bootstrap row (email 'admin') gets a distinct username so it can
-- never collide with a real admin who chose the username "admin".
UPDATE users u
   SET username = CASE
         WHEN lower(u.email) = 'admin'
           THEN 'admin_bootstrap' || CASE WHEN n.rn > 1 THEN '_' || n.rn ELSE '' END
         WHEN n.rn = 1 THEN n.base
         ELSE n.base || '_' || n.rn
       END
  FROM (
    SELECT id,
           lower(split_part(email, '@', 1)) AS base,
           row_number() OVER (
             PARTITION BY lower(split_part(email, '@', 1))
             ORDER BY created_at, id
           ) AS rn
      FROM users
  ) n
 WHERE u.id = n.id
   AND u.username IS NULL;

-- Second pass: dedupe any username that collides with a generated/legacy one
-- (e.g. legacy admin -> admin_bootstrap vs an existing admin_bootstrap@...).
UPDATE users u
   SET username = u.username || '_' || n.rn
  FROM (
    SELECT id,
           row_number() OVER (
             PARTITION BY lower(username)
             ORDER BY created_at, id
           ) AS rn
      FROM users
  ) n
 WHERE u.id = n.id
   AND n.rn > 1;

ALTER TABLE users ALTER COLUMN username SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));

-- Replace the role check to include super_admin.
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
  CHECK (role IN ('treasurer', 'auditor', 'super_admin'));

-- ===================== db/migrations/0007_staff_roles.sql =====================

-- Add the secretary staff role alongside treasurer, auditor and super_admin.
-- The super_admin account manager can create and manage staff accounts.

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
  CHECK (role IN ('treasurer', 'secretary', 'auditor', 'super_admin'));

-- ===================== db/migrations/0008_fees_and_penalties.sql =====================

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

-- ===================== db/migrations/0009_load_requests.sql =====================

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

-- ===================== db/migrations/0010_loan_requests.sql =====================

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

-- ===================== db/migrations/0011_loan_request_fulfillment.sql =====================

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

-- ===================== db/migrations/0012_patronage_and_five_month_terms.sql =====================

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

-- ===================== db/migrations/0013_patronage_batches.sql =====================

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

INSERT INTO schema_migrations (filename) VALUES
  ('0001_init.sql'),
  ('0002_idempotency.sql'),
  ('0003_attendance.sql'),
  ('0004_paper_alignment.sql'),
  ('0005_rls_lockdown.sql'),
  ('0006_username_super_admin.sql'),
  ('0007_staff_roles.sql'),
  ('0008_fees_and_penalties.sql'),
  ('0009_load_requests.sql'),
  ('0010_loan_requests.sql'),
  ('0011_loan_request_fulfillment.sql'),
  ('0012_patronage_and_five_month_terms.sql'),
  ('0013_patronage_batches.sql')
ON CONFLICT (filename) DO NOTHING;

COMMIT;
