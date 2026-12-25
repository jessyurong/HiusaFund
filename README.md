# HiusaFund

A simple, mobile-friendly web system for a purok livelihood organization in the
Philippines that lends from a **revolving fund**. It replaces paper records so
the treasurer can produce accurate reports in minutes and members can see where
the fund's money came from and went.

What it does:

- **Secure login** — argon2 password hashes, httpOnly session cookie, no public
  sign-up (first super-admin is created from env vars)
- **Members** — add, edit, deactivate/reactivate, search (name, member no, phone)
- **Finances** — paper-aligned double-entry ledger with Income (donations,
  monthly dues, fundraising, interest, fees), Operating Expenses, Patronage
  Distributions / automatic cash patronage refunds to members, Collectibles /
  Receivables, and Opening Balance
- **Revolving fund** — record member contributions (cash / GCash / bank)
- **Loans** — issue loans with flat interest, equal installments due every 5
  months (terms in multiples of 5 months) and attendance-based eligibility;
  every loan snapshots the settings used
- **Payments & receipts** — record repayments (penalty → interest → principal,
  oldest installment first), printable receipt per payment; full payoff
  automatically records a cash patronage refund of 50% of interest when paid
  before the due date, or 25% when paid on/after the due date
- **Attendance** — record monthly meetings and attendance; configurable rule for
  borrowing eligibility
- **Reports** — paper-aligned financial statements (Statement of Income, Expenses
  & Patronage, Computation of Financial Result, Statement of Financial Position,
  Trial Balance), live loan aging by member (current / 1–30 / 31–60 / 61–90 /
  90+ days), overdue loan list, and a per-member statement for transparency;
  every report downloads as CSV for printing and barangay filing
- **Settings** — append-only, versioned interest rate, penalty rate, grace days,
  max loan and attendance rules; editing never changes existing loans
- **Installable PWA** — add to home screen on Android/iOS; app shell loads
  offline while authenticated API data always comes fresh from the server
- **Audit log** — who did what and when, with before/after diffs, visible to
  both roles

## Stack

| Layer | Choice |
| --- | --- |
| UI | React 19 + TypeScript, Vite (mobile-first, no CSS framework) |
| API | Vercel serverless functions in `api/` |
| Database | Postgres (Neon in production; any Postgres works) |
| Passwords | argon2 (`@node-rs/argon2`) |
| Sessions | random token → HMAC-SHA256 stored in DB, cookie is `HttpOnly; SameSite=Strict` |

## Hard rules this codebase follows

1. **Money is integer centavos.** Every amount column is `bigint *_centavos`.
   Never store floats of pesos. All loan math lives in `api/_shared/finance.ts`
   (pure integer functions with unit tests).
2. **Business dates are Asia/Manila calendar dates** (`date` columns, `YYYY-MM-DD`
   strings in JS). Audit timestamps are `timestamptz`. The pg driver's date
   parser is pinned so date strings are never shifted by timezone.
3. **Multi-step money writes run in one transaction** — use `withTransaction()`
   from `api/_lib/db.ts`. The journal entry and audit row are written in the
   same transaction as the financial change.
4. **Financial records are never deleted.** They are voided with
   `voided_at / voided_by / void_reason`, and reversed through a
   `void_reversal` journal entry.
5. **Authentication and role are checked on the server for every request** —
   `requireUser()` / `requireRole()` at the top of each handler. The UI hiding a
   button is never the only protection.
6. **Settings are append-only versions.** A loan snapshots the settings row
   (`settings_id`, interest rate, max loan, attendance rules) at issuance, so
   editing settings never changes existing loans.
7. **No public sign-up.** The first super-admin is created from
   `ADMIN_USERNAME` / `ADMIN_EMAIL` + `ADMIN_PASSWORD` (`npm run db:seed` /
   `ensureAdminFromEnv()` on login). Login is username-only; existing accounts
   get their username backfilled from the email local part during migration 0006.

Roles (enforced server-side with 403): **super_admin** (everything + staff account management),
**treasurer** (finances, loans, payments, settings, members, attendance), **secretary**
(members and attendance writes; everything else read-only), **auditor** (read-only).

### Financial model

- **Flat interest** on the principal: `interest = principal × rate%`,
  computed at issuance and frozen on the loan.
- **Equal installments every 5 months**: loan terms must be multiples of 5
  months (5, 10, 15, ... up to 60). Principal and interest are split evenly
  across the `term / 5` installments with integer centavos (the remainder lands
  on the last installment); due dates are `issuedOn + 5, +10, ... term months`.
- **Cash patronage refund on full payment**: when the final loan payment makes
  a loan `fully_paid`, the system automatically records a cash patronage payout
  for the borrower in the same transaction as the payment, journal and audit
  row: **50% of total loan interest** if the full payment is received strictly
  before the due/maturity date, or **25% of total loan interest** if received on
  or after the due date (no grace days). The payout base is total loan interest
  (excluding penalties), is posted as Dr `PATRONAGE_DISTRIBUTED` / Cr
  `CASH_ON_HAND`, and is limited to one auto payout per loan via a unique
  `loan_id` index. Manual patronage distributions remain available, and
  existing active loans keep their stored schedules.
- **Penalty** for late payment: per overdue month on the unpaid installment
  after the loan's snapshot `graceDays`.
- **Eligibility**: the loan amount must fit the maximum loan and the available
  revolving fund, and the member must meet the current attendance rule.
- **Paper-aligned double-entry journal**: every money movement posts balanced
  lines to the chart of accounts:
  - Assets: `CASH_ON_HAND`, `LOANS_RECEIVABLE`, `COLLECTIBLES`
  - Equity: `BEGINNING_CAPITAL`, `ADJUSTMENT`
  - Income (paper report order): `DONATIONS_INCOME`, `MONTHLY_DUES_INCOME`,
    `BAKA_INCOME`, `BABOY_INCOME`, `DISHWASHING_INCOME`,
    `ABSENCE_PENALTY_INCOME`, `INTEREST_INCOME`, `PENALTY_INCOME`,
    `MEMBERSHIP_FEE_INCOME`
  - Expenses: `EXPENSES`
  - Distribution: `PATRONAGE_DISTRIBUTED`
  Reports read the journal directly — the trial balance always balances.
- **Idempotent money writes**: loans, payments, contributions, expenses,
  patronage, collectibles and opening balance accept an `idempotencyKey`
  (body field or `Idempotency-Key` header); a duplicate returns **409**
  instead of recording twice.

## Setup

```bash
pnpm install            # npm install works too
cp .env.example .env    # then fill in the values below
```

Environment variables (see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string (Neon pooled URL in production) |
| `SESSION_SECRET` | HMAC key for session tokens — `openssl rand -hex 32` |
| `ADMIN_USERNAME` | Super-admin's login name (e.g. `jessie yurong`) |
| `ADMIN_EMAIL` | Account email; optional — derived from the username if omitted |
| `ADMIN_PASSWORD` | Password (min 8 chars) — keep this in Vercel env, never the repo |
| `ADMIN_NAME` | Display name shown in the audit log |

Database:

```bash
pnpm db:migrate   # applies db/migrations/*.sql (tracked in schema_migrations)
pnpm db:seed      # initial settings version + admin user (idempotent)
pnpm db:sample    # optional demo data: paper-aligned financial report (idempotent)
```

Initial settings seed: **5%** flat interest, **3%** penalty per overdue month,
**3** grace days, **₱10,000** max loan, attendance **4 of 5** meetings.

### Sample data — aligned with the paper financial report

`pnpm db:sample` fills an **empty** organization with demo records by calling
the real API (so journal entries, audit rows, schedules and balances are
produced exactly like normal use). It skips if any member already exists, so it
is safe to re-run.

What it creates (all names, phones and amounts are fictional):

- **10 members** (`M-0001`–`M-0010`) with Filipino names, purok addresses in
  Brgy. San Isidro, Cabuyao City, Laguna, phone numbers, join dates and notes.
  Nine are active; Alfonso Flores (`M-0010`) moved to Quezon and is deactivated.
- **6 monthly meetings** (the last 6 months) with attendance for every member.
- **Paper-aligned financial records** that reproduce the organization's FINAL
  FINANCIAL REPORT to the exact centavo:

  | Figure | Paper amount | Sample data |
  | --- | --- | --- |
  | Beginning Capital | ₱94,043.00 | Opening balance (Dr CASH ₱94,043 / Cr BEGINNING_CAPITAL) dated last month |
  | Donations | ₱4,047.00 | ₱3,400 + ₱647 (note: "Additional donation received — recorded late per the paper financial report") |
  | Monthly Dues | ₱1,980.00 | 10 collectibles (₱180..₱240) charged to 10 members |
  | Baka/Head | ₱300.00 | Cash receipt |
  | Baboy/Head | ₱100.00 | Cash receipt |
  | Dishwashing | ₱600.00 | Cash receipt |
  | Absence Penalties | ₱3,175.00 | 10 collectibles (₱150..₱500) charged to 10 members |
  | Interest Income | ₱52,063.00 | ₱50,495 cash + ₱1,568 collectible (accrued) |
  | Membership Fee | ₱125.00 | 5 collectibles × ₱25 |
  | **TOTAL INCOME** | **₱62,390.00** | **6,239,000 centavos** |
  | Operating Expenses | ₱43,890.00 | 5 expense entries (Livelihood supplies, Meals & snacks, Transport, Repairs, Office supplies) |
  | Patronage Distributed | ₱25,831.00 | 10 distributions (₱1,950..₱3,100) |
  | Surplus Before Patronage | ₱18,500.00 | 1,850,000 centavos |
  | **Net Deficit After Distribution** | **(₱7,331.00)** | **−733,100 centavos** |
  | Cash on Hand | ₱79,864.00 | 7,986,400 centavos |
  | Collectibles / Receivables | ₱6,848.00 | 684,800 centavos |
  | **TOTAL ASSETS** | **₱86,712.00** | **8,671,200 centavos** |
  | Ending Fund Balance | ₱86,712.00 | Matches total assets — **books balanced** |
  | Trial Balance (debits = credits) | ₱156,433.00 | 15,643,300 centavos |

Resulting state exactly matches the paper report: cash ₱79,864.00, collectibles
₱6,848.00, total assets ₱86,712.00, ending fund balance ₱86,712.00, trial
balance ₱156,433.00 — **books balanced**.

## Development & testing

```bash
pnpm dev          # embedded Postgres + API + Vite UI on http://127.0.0.1:5173
```

No Vercel CLI, Neon account, or local Postgres install is needed for local
development. `pnpm dev` boots a throwaway embedded Postgres, runs migrations
and seed, starts the real API handlers on `:3000`, and serves the Vite UI on
`:5173` (which proxies `/api` to the local API). Default login is printed on
startup (username `treasurer` / password `treasurer-pass-1` — the username is
derived from `ADMIN_EMAIL`, overridable with `ADMIN_USERNAME`; same `ADMIN_*`
env vars).

In local dev the sample data above is seeded automatically so the app opens
with members, meetings, income, expenses, patronage, collectibles, opening
balance and reports already populated. Set `SKIP_SAMPLE_DATA=1 pnpm dev` to
start with an empty organization instead.

```bash
pnpm typecheck    # type-checks src/, api/, and scripts/
pnpm test         # unit tests: loan math, attendance rules, aging buckets, CSV helpers, accounts, financial statements CSV
pnpm smoke        # end-to-end: embedded Postgres → migrate → seed → real HTTP calls (66 checks)
pnpm build        # production UI build (vite build)
```

`pnpm smoke` runs the actual Vercel handlers over local HTTP against a fresh
embedded database: auth and rate limiting, members, contributions, loans,
payments, journal balance, attendance eligibility, settings versions, reports,
CSV downloads, audit trail, and the new finance modules (expenses, patronage,
collectibles, opening balance).

## Deploy to Vercel

1. Create a Neon database and run `pnpm db:migrate && pnpm db:seed` against it
   locally (point `DATABASE_URL` at Neon first).
2. Import the repo into Vercel (framework: Vite). `vercel.json` is already set.
3. Set `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`,
   `ADMIN_NAME` (and `ADMIN_EMAIL` if you want a specific email) in the project
   environment variables. Make sure all migrations including `0007` are applied
   (`pnpm db:migrate`) before deploying the build that supports secretary and staff
   account management.
4. Deploy. Serverless functions come from `api/` (files/folders starting with
   `_` are ignored by Vercel, which is how `api/_lib/` stays private).

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Local dev: embedded Postgres + API (`:3000`) + Vite UI (`:5173`) |
| `pnpm build` | Production UI build (`vite build`) |
| `pnpm typecheck` | Type-checks `src/`, `api/`, and `scripts/` |
| `pnpm test` | Unit tests (`tsx --test tests/*.test.ts`) |
| `pnpm db:migrate` | Apply pending SQL migrations |
| `pnpm db:seed` | Seed settings + admin user (idempotent) |
| `pnpm db:sample` | Add paper-aligned sample data to an empty database (idempotent) |
| `pnpm smoke` | End-to-end test against a throwaway embedded Postgres (66 checks) |

## Project layout

```
api/                     Vercel serverless functions
  _lib/                  shared server code (ignored by Vercel routing)
    auth.ts              sessions, argon2, requireUser/requireRole, env admin
    db.ts                pg pool, type parsers, withTransaction()
    audit.ts             writeAudit() — same tx as the change
    ledger.ts            settings lookup, postJournalEntry(), fund balance, idempotency key
    reports.ts           report queries: financial statements, aging, member statement
    reportCsv.ts         CSV builders for the downloadable reports
    csv.ts               RFC 4180 CSV escaping + formula-injection guard + download response
    attendance.ts        meetings, attendance records, eligibility summary
    codes.ts             nextNo() human codes (M-0001, L-0001, RCP-0001, …)
    ratelimit.ts         login brute-force protection
    validate.ts          request validation helpers
    mappers.ts           DB row → API shape (camelCase)
  auth/                  login, logout, me
  members/               list/create, get/patch
  contributions/         list/create fund contributions (categorized income)
  expenses/              list/create operating expenses
  patronage/             list/create patronage distributions to members
  collectibles/          list/create collectibles (amounts owed to the fund)
  collectibles/pay/      POST only — record payment against a collectible
  fund/opening/          GET/POST opening balance (recorded once)
  loans/                 list/create, detail (schedule + payments)
  payments/              list/create, payment receipt
  attendance/            list/create meetings, get/patch one meeting
  settings/              get current + history, create new version
  audit/                 audit trail (both roles can read)
  reports/               GET reports, GET member statement, GET CSV export
db/
  migrations/*.sql       schema (money = bigint centavos, date = Manila)
  migrate.ts, seed.ts, sample.ts
api/_shared/            types + pure helpers used by api/ and src/
  accounts.ts            chart of accounts, income/collectible categories
  domain.ts              API domain types
  finance.ts             loan math: interest, schedule, allocation, eligibility, journal check
  reports.ts             report types + aging bucket math
  attendance.ts          attendance/eligibility rules
  dates.ts, money.ts     Manila date & centavo helpers
src/                     React app (pages, components, auth context, styles)
  pages/
    FinancesPage.tsx     Income / Expenses / Patronage / Collectibles / Opening tabs
    ReportsPage.tsx      Paper-aligned financial statements + aging + member statement
tests/                   unit tests (finance, attendance, reports/CSV, accounts)
scripts/                 dev runner + smoke test (embedded Postgres + local HTTP adapter)
```

## API overview

All endpoints require the `hf_session` cookie except `POST /api/auth/login`.
All roles can read; writes are role-gated server-side (403): secretary can write
members and attendance, treasurer/super_admin can write finances and settings,
and only super_admin can manage staff accounts.

| Method & path | Notes |
| --- | --- |
| `POST /api/auth/login` | rate-limited (10 / 15 min), audited (`auth.login`, `auth.login_failed`) |
| `POST /api/auth/logout` | destroys the session, audited |
| `GET /api/auth/me` | current user |
| `GET /api/members` | `?search=&status=&limit=`; includes attendance summary |
| `POST /api/members` | treasurer, secretary, or super_admin; creates member, assigns `M-0001`-style number, audited |
| `GET /api/members/:id` | member, attendance history + last 20 audit entries |
| `PATCH /api/members/:id` | treasurer, secretary, or super_admin; edit / deactivate / reactivate, audited with before/after diff |
| `GET /api/contributions` | `?limit=` — list categorized income + available funds |
| `POST /api/contributions` | treasurer or super_admin only; category, optional member or payer name, note; Dr CASH / Cr income account |
| `GET /api/expenses` | `?limit=` — list operating expenses |
| `POST /api/expenses` | treasurer or super_admin only; category, description, amount, paid on, method, payee; Dr EXPENSES / Cr CASH |
| `GET /api/patronage` | `?limit=` — list manual and automatic patronage distributions (with loan, source, rate, interest base and on-time fields) |
| `POST /api/patronage` | treasurer or super_admin only; member, amount, distributed on, method; manual distribution, Dr PATRONAGE_DISTRIBUTED / Cr CASH |
| `GET /api/collectibles` | `?limit=` — list collectibles with summary (outstanding, count, open) |
| `POST /api/collectibles` | treasurer or super_admin only; member, category, description, amount, charged on; Dr COLLECTIBLES / Cr income account |
| `POST /api/collectibles/pay` | treasurer or super_admin only; collectibleId, amount, received on, method; Dr CASH / Cr COLLECTIBLES; blocks overpayment |
| `GET /api/fund/opening` | current opening balance (if any) |
| `POST /api/fund/opening` | treasurer or super_admin only; cash, collectibles, date, note; recorded **once** (409 on second attempt) |
| `GET /api/loans` | `?status=&search=&memberId=&overdue=1` — live balances + summary |
| `POST /api/loans` | treasurer or super_admin only; term must be a multiple of 5 months (5–60); validates eligibility, max loan, available funds; snapshots settings |
| `GET /api/loans/:id` | loan + evaluated schedule + payments + linked patronage payout (if any) + recent audit |
| `GET /api/payments` | `?loanId=` — list payments |
| `POST /api/payments` | treasurer or super_admin only; allocates to oldest installments, updates balances, posts journal; a final payoff auto-records the 50% / 25% cash patronage refund |
| `GET /api/payments/:id` | payment receipt with balance after payment |
| `GET /api/attendance` | meetings list + eligibility rules |
| `POST /api/attendance` | treasurer, secretary, or super_admin; create a meeting with attendance records |
| `GET /api/attendance/:id` | meeting + attendance records + per-member history |
| `PATCH /api/attendance/:id` | treasurer, secretary, or super_admin; edit meeting/attendance, audited |
| `GET /api/settings` | current settings (as of today) + full version history |
| `POST /api/settings` | treasurer or super_admin only; append a new version, audited |
| `GET /api/users` | super_admin only — list staff accounts |
| `POST /api/users` | super_admin only — create staff account (username, displayName, email optional, role, password) |
| `GET /api/users/:id` | super_admin only — account + recent audit entries |
| `PATCH /api/users/:id` | super_admin only — edit profile/role, reset password, activate/deactivate, audited |
| `GET /api/audit` | `?entityType=&entityId=&action=&limit=&offset=`, all roles, newest first |
| `GET /api/reports` | `?from=&to=` (defaults to this Manila month) — paper-aligned financial statements + aging + overdue list |
| `GET /api/reports/member` | `?memberId=` — one member's statement: totals, contributions (with category/source), loans, payments |
| `GET /api/reports/export` | `?type=fund|aging|overdue|member&from=&to=[&memberId=]` — CSV download |

Every mutating endpoint writes an `audit_log` row in the same database
transaction as the change: actor (`Name <email>`), action, entity, and a
before/after diff.

### Report definitions (paper-aligned)

- **Financial Statements** (as of `to` date, period `from`–`to`):
  - **Statement of Income** — every income account in paper order, total income.
  - **Expenses & Patronage** — total operating expenses with category breakdown,
    patronage distributed to members, total expenses and distribution.
  - **Computation of Financial Result** — total income, less total expenses,
    surplus before patronage, less patronage distributed, net surplus/deficit
    after distribution.
  - **Statement of Financial Position** — assets (cash on hand, collectibles/
    receivables split into loans receivable and other collectibles), capital
    (beginning capital, capital additions in period, net result after
    distribution, ending fund balance), books balanced YES/NO.
  - **Trial Balance** — all accounts with non-zero cumulative balances in
    paper section order (asset, expense, distribution, equity, income), total
    debit = total credit.
- **Loan aging** (active loans, as of today): each unpaid installment remainder
  is placed in `current`, `1–30`, `31–60`, `61–90` or `90+` days past due
  (respecting each loan's snapshot grace days), grouped per member and listed
  per overdue loan.
- **Member statement**: contributions (with income category and source —
  member name or payer name), loans and payments for one member (voided rows
  visible but excluded from totals), with total contributed, borrowed, repaid
  (principal / interest / penalty split) and outstanding.

### CSV exports

- `type=fund` → **Financial Statements** (paper format with all five sections + trial balance)
- `type=aging` → Loan aging matrix by member
- `type=overdue` → One row per overdue loan with day buckets and components
- `type=member` → Per-member statement with categorized contributions

All CSV files include UTF-8 BOM for Excel, CRLF line endings, formula-injection
guards, and are served with `Content-Disposition: attachment` and `Cache-Control: no-store`.

## Suggested features (based on the paper-aligned data)

The paper financial report reveals these natural next features:

1. **Auto absence-penalty billing from attendance** — attendance records already
   track `absent` vs `excused`; a scheduled job or meeting-close action could
   auto-create `absence_penalty` collectibles per member per missed meeting.

2. **Monthly-dues billing / aging ledger per member** — the paper shows ₱1,980
   in monthly dues collectibles. A recurring monthly job could charge each
   active member their share, with a member-level sub-ledger and aging
   (current / 1–30 / 31–60 / 61–90 / 90+ days past due).

3. **Membership fee auto-charge on join** — ₱25 per member per the paper. A
   `POST /api/members` could optionally create a `membership_fee` collectible
   automatically.

4. **Patronage calculator** — the paper distributes ₱25,831 across 10 members
   based on share capital or another formula. A calculator screen (input: total
   distributable, method: equal / proportional / fixed) would produce the 10
   distribution rows ready for treasurer approval.

5. **Collectibles sub-ledger & aging reminders** — the paper's ₱6,848 in
   collectibles needs a per-member aging view (like loan aging) and
   SMS/notification reminders for overdue collectibles.

6. **Expense categories + receipts + budget vs actual** — the 5 expense
   categories in the paper (Livelihood supplies, Meals & snacks, Transport,
   Repairs, Office supplies) could be formalized with budget amounts and
   attachment of receipt images/PDFs.

7. **Print-ready President sign-off & period locking** — the report is "Prepared
   for review and approval by the President." A "Lock period" button that
   voids further journal entries in a closed period and generates a PDF with
   President signature line would formalize the workflow.

8. **Adjustment documentation notes** — the ₱647 donation adjustment has a note
   in the sample data. A formal `ADJUSTMENT` journal entry type with mandatory
   note and supporting document reference would make such corrections auditable.

9. **Period closing & carry-forward** — automated fiscal-year close that posts
   the net result to `BEGINNING_CAPITAL` (or `ADJUSTMENT`) and carries forward
   the ending fund balance as next period's opening balance.

10. **Member transparency portal** — a read-only view (separate login or token
    link) where members can see their own contributions, collectibles, loans,
    patronage received and the fund's overall position, matching the
    "transparency and accountability" goal stated in the paper report.
