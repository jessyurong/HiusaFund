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
