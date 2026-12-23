// DB assembly for financial reports: paper-aligned financial statements from
// the double-entry journal (income, expenses & patronage, position, trial
// balance), live loan aging, and per-member statements. Read-only — both roles.

import type { Queryable } from './db';
import { badRequest } from './errors';
import { requireDate } from './validate';
import { manilaToday } from '../_shared/dates';
import {
  assessSchedulePenalties,
  computeLoanBalances,
  evaluateSchedule,
  type InstallmentState,
} from '../_shared/finance';
import {
  ACCOUNT_LABELS,
  CHART_OF_ACCOUNTS,
  INCOME_ACCOUNTS,
  type AccountSection,
} from '../_shared/accounts';
import {
  computeAgingBuckets,
  emptyAgingBuckets,
  overdueTotalCentavos,
  sumAgingBuckets,
  type AgingBuckets,
  type AgingMemberRow,
  type ExpensesSummary,
  type FinancialPosition,
  type FinancialStatements,
  type IncomeStatement,
  type LoanPortfolioSummary,
  type MemberStatement,
  type OverdueLoanRow,
  type ReportsResponse,
  type StatementLine,
  type StatementLoan,
  type StatementPayment,
  type TrialBalance,
  type TrialBalanceRow,
} from '../_shared/reports';
import type {
  Contribution,
  LoanStatus,
  MemberStatus,
  PaymentMethod,
} from '../_shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export interface ReportRange {
  from: string;
  to: string;
}

/**
 * Resolve the report period from query params. Defaults to the current Manila
 * month (to = today, from = first of that month). `from` must not exceed `to`.
 */
export function resolveReportRange(query: Record<string, unknown>): ReportRange {
  const today = manilaToday();
  const to = requireDate(query.to, 'To date', today);
  const from = requireDate(query.from, 'From date', `${to.slice(0, 7)}-01`);
  if (from > to) throw badRequest('From date cannot be after the to date.');
  return { from, to };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

// ---------- financial statements (paper-aligned) ----------

interface AccountSumRow {
  account: string;
  debit: number;
  credit: number;
}

interface ExpenseCategorySumRow {
  category: string;
  total: number;
}

type AccountSums = Map<string, { debit: number; credit: number }>;

function toAccountSums(rows: readonly AccountSumRow[]): AccountSums {
  const sums: AccountSums = new Map();
  for (const row of rows) {
    sums.set(row.account, { debit: Number(row.debit), credit: Number(row.credit) });
  }
  return sums;
}

/** Debit − credit balance for an account (0 when the account has no lines). */
function netDebit(sums: AccountSums, account: string): number {
  const s = sums.get(account);
  return s ? s.debit - s.credit : 0;
}

/** Credit − debit balance for an account (normal side of income / equity). */
function netCredit(sums: AccountSums, account: string): number {
  return -netDebit(sums, account);
}

/** Trial balance presentation order, mirroring the paper report. */
const TRIAL_BALANCE_SECTIONS: readonly AccountSection[] = [
  'asset',
  'expense',
  'distribution',
  'equity',
  'income',
];

/**
 * Build the organization's financial statements for a period from the
 * double-entry journal:
 *   - Statement of Income (income accounts, period movement)
 *   - Expenses (operating, with category breakdown) + patronage distribution
 *   - Computation of financial result (surplus before / after patronage)
 *   - Statement of Financial Position as of the period end
 *   - Trial Balance (cumulative debit / credit balances as of period end)
 * All amounts are integer centavos.
 */
export async function getFinancialStatements(
  db: Queryable,
  range: ReportRange,
): Promise<FinancialStatements> {
  const { from, to } = range;
  const [periodRes, cumulativeRes, priorRes, expenseCatRes] = await Promise.all([
    db.query<AccountSumRow>(
      `SELECT jl.account,
              COALESCE(SUM(jl.debit_centavos), 0)::bigint AS debit,
              COALESCE(SUM(jl.credit_centavos), 0)::bigint AS credit
         FROM journal_entries je
         JOIN journal_lines jl ON jl.journal_entry_id = je.id
        WHERE je.voided_at IS NULL
          AND je.occurred_on BETWEEN $1 AND $2
        GROUP BY jl.account`,
      [from, to],
    ),
    db.query<AccountSumRow>(
      `SELECT jl.account,
              COALESCE(SUM(jl.debit_centavos), 0)::bigint AS debit,
              COALESCE(SUM(jl.credit_centavos), 0)::bigint AS credit
         FROM journal_entries je
         JOIN journal_lines jl ON jl.journal_entry_id = je.id
        WHERE je.voided_at IS NULL
          AND je.occurred_on <= $1
        GROUP BY jl.account`,
      [to],
    ),
    db.query<AccountSumRow>(
      `SELECT jl.account,
              COALESCE(SUM(jl.debit_centavos), 0)::bigint AS debit,
              COALESCE(SUM(jl.credit_centavos), 0)::bigint AS credit
         FROM journal_entries je
         JOIN journal_lines jl ON jl.journal_entry_id = je.id
        WHERE je.voided_at IS NULL
          AND je.occurred_on < $1
        GROUP BY jl.account`,
      [from],
    ),
    db.query<ExpenseCategorySumRow>(
      `SELECT category, COALESCE(SUM(amount_centavos), 0)::bigint AS total
         FROM expenses
        WHERE voided_at IS NULL
          AND paid_on BETWEEN $1 AND $2
        GROUP BY category
        ORDER BY total DESC, category ASC`,
      [from, to],
    ),
  ]);

  const period = toAccountSums(periodRes.rows);
  const cumulative = toAccountSums(cumulativeRes.rows);
  const prior = toAccountSums(priorRes.rows);

  // Statement of Income — every income account in chart (paper) order.
  const lines: StatementLine[] = INCOME_ACCOUNTS.map((meta) => ({
    account: meta.code,
    label: meta.label,
    amountCentavos: netCredit(period, meta.code),
  }));
  const totalIncomeCentavos = lines.reduce((sum, line) => sum + line.amountCentavos, 0);
  const income: IncomeStatement = { lines, totalIncomeCentavos };

  // Operating expenses + patronage distribution (presented separately).
  const totalExpensesCentavos = netDebit(period, 'EXPENSES');
  const byCategory = expenseCatRes.rows.map((row) => ({
    category: row.category,
    amountCentavos: Number(row.total),
  }));
  const expenses: ExpensesSummary = { totalCentavos: totalExpensesCentavos, byCategory };
  const patronageDistributedCentavos = netDebit(period, 'PATRONAGE_DISTRIBUTED');

  const surplusBeforePatronageCentavos = totalIncomeCentavos - totalExpensesCentavos;
  const netResultAfterDistributionCentavos =
    surplusBeforePatronageCentavos - patronageDistributedCentavos;
  const totalExpensesAndDistributionCentavos =
    totalExpensesCentavos + patronageDistributedCentavos;

  // Statement of Financial Position as of the period end.
  const cashOnHandCentavos = netDebit(cumulative, 'CASH_ON_HAND');
  const loansReceivableCentavos = netDebit(cumulative, 'LOANS_RECEIVABLE');
  const otherCollectiblesCentavos = netDebit(cumulative, 'COLLECTIBLES');
  const collectiblesAndReceivablesCentavos =
    loansReceivableCentavos + otherCollectiblesCentavos;
  const totalAssetsCentavos = cashOnHandCentavos + collectiblesAndReceivablesCentavos;

  // Fund balance carried into the period: capital + all prior income, less
  // prior expenses and patronage.
  let beginningCapitalCentavos =
    netCredit(prior, 'BEGINNING_CAPITAL') + netCredit(prior, 'ADJUSTMENT');
  for (const meta of INCOME_ACCOUNTS) {
    beginningCapitalCentavos += netCredit(prior, meta.code);
  }
  beginningCapitalCentavos -= netDebit(prior, 'EXPENSES') + netDebit(prior, 'PATRONAGE_DISTRIBUTED');

  // Capital recorded inside the period (opening entry / adjustments) — zero
  // for a normal monthly report.
  const capitalAdditionsCentavos =
    netCredit(period, 'BEGINNING_CAPITAL') + netCredit(period, 'ADJUSTMENT');
  const endingFundBalanceCentavos =
    beginningCapitalCentavos + netResultAfterDistributionCentavos + capitalAdditionsCentavos;

  const position: FinancialPosition = {
    cashOnHandCentavos,
    loansReceivableCentavos,
    otherCollectiblesCentavos,
    collectiblesAndReceivablesCentavos,
    totalAssetsCentavos,
    beginningCapitalCentavos,
    netResultCentavos: netResultAfterDistributionCentavos,
    capitalAdditionsCentavos,
    endingFundBalanceCentavos,
    balanced: endingFundBalanceCentavos === totalAssetsCentavos,
  };

  // Trial Balance: cumulative debit/credit balance of every account with activity.
  const trialRows: TrialBalanceRow[] = [];
  for (const section of TRIAL_BALANCE_SECTIONS) {
    const accounts = CHART_OF_ACCOUNTS.filter((a) => a.section === section).sort(
      (a, b) => a.order - b.order,
    );
    for (const meta of accounts) {
      const net = netDebit(cumulative, meta.code);
      if (net === 0) continue;
      trialRows.push({
        account: meta.code,
        label: ACCOUNT_LABELS[meta.code],
        section,
        debitCentavos: net > 0 ? net : 0,
        creditCentavos: net < 0 ? -net : 0,
      });
    }
  }
  const totalDebitCentavos = trialRows.reduce((sum, r) => sum + r.debitCentavos, 0);
  const totalCreditCentavos = trialRows.reduce((sum, r) => sum + r.creditCentavos, 0);
  const trialBalance: TrialBalance = {
    rows: trialRows,
    totalDebitCentavos,
    totalCreditCentavos,
    balanced: totalDebitCentavos === totalCreditCentavos,
  };

  return {
    period: { from, to },
    asOfDate: to,
    income,
    expenses,
    patronageDistributedCentavos,
    surplusBeforePatronageCentavos,
    netResultAfterDistributionCentavos,
    totalExpensesAndDistributionCentavos,
    position,
    trialBalance,
  };
}

// ---------- loan aging ----------

interface ActiveLoanRow {
  id: string;
  loan_no: string;
  member_id: string;
  member_no: string;
  member_name: string;
  issued_on: string;
  maturity_on: string | null;
  penalty_rate_pct: number;
  grace_days: number;
}

interface ScheduleRow {
  loan_id: string;
  installment_no: number;
  due_on: string;
  principal_centavos: number;
  interest_centavos: number;
  penalty_centavos: number;
  paid_principal_centavos: number;
  paid_interest_centavos: number;
  paid_penalty_centavos: number;
}

function mapScheduleRows(rows: readonly ScheduleRow[]): Map<string, InstallmentState[]> {
  const byLoan = new Map<string, InstallmentState[]>();
  for (const row of rows) {
    const list = byLoan.get(row.loan_id) ?? [];
    list.push({
      installmentNo: Number(row.installment_no),
      dueOn: row.due_on,
      principalCentavos: Number(row.principal_centavos),
      interestCentavos: Number(row.interest_centavos),
      penaltyCentavos: Number(row.penalty_centavos),
      paidPrincipalCentavos: Number(row.paid_principal_centavos),
      paidInterestCentavos: Number(row.paid_interest_centavos),
      paidPenaltyCentavos: Number(row.paid_penalty_centavos),
    });
    byLoan.set(row.loan_id, list);
  }
  return byLoan;
}

async function loadSchedules(
  db: Queryable,
  loanIds: readonly string[],
): Promise<Map<string, InstallmentState[]>> {
  if (loanIds.length === 0) return new Map();
  const { rows } = await db.query<ScheduleRow>(
    `SELECT loan_id, installment_no, due_on,
            principal_centavos, interest_centavos, penalty_centavos,
            paid_principal_centavos, paid_interest_centavos, paid_penalty_centavos
       FROM loan_schedule
      WHERE loan_id = ANY($1::uuid[])
      ORDER BY loan_id, installment_no`,
    [loanIds],
  );
  return mapScheduleRows(rows);
}

export interface AgingReport {
  portfolio: LoanPortfolioSummary;
  agingTotals: AgingBuckets;
  agingByMember: AgingMemberRow[];
  overdueLoans: OverdueLoanRow[];
}

/**
 * Live aging of every active loan as of `asOfDate`: unpaid remainders are
 * split into current / 1–30 / 31–60 / 61–90 / 90+ days past due (each loan's
 * own grace period applies), grouped per member and listed per overdue loan.
 */
export async function getAgingReport(db: Queryable, asOfDate: string): Promise<AgingReport> {
  const [loansRes, paidCountRes] = await Promise.all([
    db.query<ActiveLoanRow>(
      `SELECT l.id, l.loan_no, l.member_id, m.member_no, m.full_name AS member_name,
              l.issued_on, l.maturity_on, s.penalty_rate_pct, s.grace_days
         FROM loans l
         JOIN members m ON m.id = l.member_id
         JOIN settings s ON s.id = l.settings_id
        WHERE l.status = 'active'
        ORDER BY m.full_name ASC, l.loan_no ASC`,
    ),
    db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM loans WHERE status = 'fully_paid'`),
  ]);

  const loans = loansRes.rows;
  const scheduleByLoan = await loadSchedules(
    db,
    loans.map((l) => l.id),
  );

  const members = new Map<string, AgingMemberRow>();
  const overdueLoans: OverdueLoanRow[] = [];
  let outstandingPrincipalCentavos = 0;
  let outstandingInterestCentavos = 0;
  let outstandingPenaltyCentavos = 0;

  for (const loan of loans) {
    const schedule = assessSchedulePenalties(
      scheduleByLoan.get(loan.id) ?? [],
      asOfDate,
      Number(loan.grace_days),
      Number(loan.penalty_rate_pct),
    );
    const graceDays = Number(loan.grace_days);
    const evaluated = evaluateSchedule(schedule, asOfDate, graceDays);
    const balances = computeLoanBalances(schedule, asOfDate, graceDays);
    const buckets = computeAgingBuckets(schedule, asOfDate, graceDays);

    outstandingPrincipalCentavos += balances.outstandingPrincipalCentavos;
    outstandingInterestCentavos += balances.outstandingInterestCentavos;
    outstandingPenaltyCentavos += balances.outstandingPenaltyCentavos;

    let overdueInstallments = 0;
    let oldestOverdueDays = 0;
    for (const inst of evaluated) {
      if (inst.isOverdue && inst.remainingCentavos > 0) {
        overdueInstallments += 1;
        if (inst.overdueDays > oldestOverdueDays) oldestOverdueDays = inst.overdueDays;
      }
    }

    let member = members.get(loan.member_id);
    if (!member) {
      member = {
        ...emptyAgingBuckets(),
        memberId: loan.member_id,
        memberNo: loan.member_no,
        memberName: loan.member_name,
        activeLoanCount: 0,
        overdueLoanCount: 0,
        oldestOverdueDays: 0,
      };
      members.set(loan.member_id, member);
    }
    member.activeLoanCount += 1;
    member.currentCentavos += buckets.currentCentavos;
    member.days1to30Centavos += buckets.days1to30Centavos;
    member.days31to60Centavos += buckets.days31to60Centavos;
    member.days61to90Centavos += buckets.days61to90Centavos;
    member.days90plusCentavos += buckets.days90plusCentavos;
    member.totalCentavos += buckets.totalCentavos;

    if (overdueInstallments > 0) {
      member.overdueLoanCount += 1;
      if (oldestOverdueDays > member.oldestOverdueDays) {
        member.oldestOverdueDays = oldestOverdueDays;
      }
      overdueLoans.push({
        loanId: loan.id,
        loanNo: loan.loan_no,
        memberId: loan.member_id,
        memberNo: loan.member_no,
        memberName: loan.member_name,
        issuedOn: loan.issued_on,
        maturityOn: loan.maturity_on,
        overdueInstallments,
        oldestOverdueDays,
        outstandingPrincipalCentavos: balances.outstandingPrincipalCentavos,
        outstandingInterestCentavos: balances.outstandingInterestCentavos,
        outstandingPenaltyCentavos: balances.outstandingPenaltyCentavos,
        outstandingTotalCentavos: balances.totalOutstandingCentavos,
        currentCentavos: buckets.currentCentavos,
        days1to30Centavos: buckets.days1to30Centavos,
        days31to60Centavos: buckets.days31to60Centavos,
        days61to90Centavos: buckets.days61to90Centavos,
        days90plusCentavos: buckets.days90plusCentavos,
        totalCentavos: buckets.totalCentavos,
      });
    }
  }

  // Biggest overdue exposure first, then name.
  const agingByMember = [...members.values()].sort((a, b) => {
    const diff = overdueTotalCentavos(b) - overdueTotalCentavos(a);
    if (diff !== 0) return diff;
    const byName = a.memberName.localeCompare(b.memberName);
    return byName !== 0 ? byName : a.memberNo.localeCompare(b.memberNo);
  });

  overdueLoans.sort(
    (a, b) => b.oldestOverdueDays - a.oldestOverdueDays || a.loanNo.localeCompare(b.loanNo),
  );

  return {
    portfolio: {
      activeLoanCount: loans.length,
      fullyPaidLoanCount: Number(paidCountRes.rows[0]?.n ?? 0),
      outstandingPrincipalCentavos,
      outstandingInterestCentavos,
      outstandingPenaltyCentavos,
      totalOutstandingCentavos:
        outstandingPrincipalCentavos + outstandingInterestCentavos + outstandingPenaltyCentavos,
      overdueLoanCount: overdueLoans.length,
      overdueMemberCount: new Set(overdueLoans.map((l) => l.memberId)).size,
    },
    agingTotals: sumAgingBuckets(agingByMember),
    agingByMember,
    overdueLoans,
  };
}

// ---------- combined report ----------

/** Build the full reports payload: financial statements for the period +
 * loan aging as of today (Manila). */
export async function buildReports(db: Queryable, range: ReportRange): Promise<ReportsResponse> {
  const asOfDate = manilaToday();
  const [statements, aging] = await Promise.all([
    getFinancialStatements(db, range),
    getAgingReport(db, asOfDate),
  ]);

  return {
    asOfDate,
    period: { from: range.from, to: range.to },
    statements,
    portfolio: aging.portfolio,
    agingTotals: aging.agingTotals,
    agingByMember: aging.agingByMember,
    overdueLoans: aging.overdueLoans,
  };
}

// ---------- member statement ----------

interface StatementMemberRow {
  id: string;
  member_no: string;
  full_name: string;
  phone: string | null;
  address: string | null;
  status: string;
  joined_on: string;
}

interface StatementContributionRow {
  id: string;
  contribution_no: string;
  member_id: string | null;
  member_no: string | null;
  member_name: string | null;
  category: Contribution['category'];
  payer_name: string | null;
  note: string | null;
  amount_centavos: number;
  received_on: string;
  method: PaymentMethod;
  reference: string | null;
  journal_entry_id: string;
  received_by: string;
  received_by_name: string;
  voided_at: Date | string | null;
  void_reason: string | null;
  created_at: Date | string;
}

interface StatementLoanRow {
  id: string;
  loan_no: string;
  principal_centavos: number;
  interest_rate_pct: number;
  interest_centavos: number;
  term_months: number;
  purpose: string | null;
  status: LoanStatus;
  issued_on: string;
  maturity_on: string | null;
  void_reason: string | null;
  penalty_rate_pct: number;
  grace_days: number;
}

interface StatementPaymentRow {
  id: string;
  payment_no: string;
  loan_no: string;
  amount_centavos: number;
  received_on: string;
  method: PaymentMethod;
  reference: string | null;
  allocation: { principal?: number; interest?: number; penalty?: number } | null;
  voided_at: Date | string | null;
  void_reason: string | null;
}

/**
 * One member's transparency statement: every contribution, loan and payment
 * plus totals (contributed, borrowed, repaid, outstanding). Voided rows stay
 * visible with their reason but do not count toward the totals.
 */
export async function getMemberStatement(
  db: Queryable,
  memberId: string,
): Promise<MemberStatement | null> {
  const memberRes = await db.query<StatementMemberRow>(
    `SELECT id, member_no, full_name, phone, address, status, joined_on
       FROM members
      WHERE id = $1`,
    [memberId],
  );
  const memberRow = memberRes.rows[0];
  if (!memberRow) return null;

  const asOfDate = manilaToday();
  const [contribRes, loanRes, payRes] = await Promise.all([
    db.query<StatementContributionRow>(
      `SELECT c.id, c.contribution_no, c.member_id, m.member_no, m.full_name AS member_name,
              c.category, c.payer_name, c.note,
              c.amount_centavos, c.received_on, c.method, c.reference, c.journal_entry_id,
              c.received_by, u.display_name AS received_by_name,
              c.voided_at, c.void_reason, c.created_at
         FROM fund_contributions c
         LEFT JOIN members m ON m.id = c.member_id
         JOIN users u ON u.id = c.received_by
        WHERE c.member_id = $1
        ORDER BY c.received_on DESC, c.created_at DESC`,
      [memberId],
    ),
    db.query<StatementLoanRow>(
      `SELECT l.id, l.loan_no, l.principal_centavos, l.interest_rate_pct, l.interest_centavos,
              l.term_months, l.purpose, l.status, l.issued_on, l.maturity_on, l.void_reason,
              s.penalty_rate_pct, s.grace_days
         FROM loans l
         JOIN settings s ON s.id = l.settings_id
        WHERE l.member_id = $1
        ORDER BY l.created_at DESC, l.loan_no DESC`,
      [memberId],
    ),
    db.query<StatementPaymentRow>(
      `SELECT p.id, p.payment_no, l.loan_no, p.amount_centavos, p.received_on, p.method,
              p.reference, p.allocation, p.voided_at, p.void_reason
         FROM payments p
         JOIN loans l ON l.id = p.loan_id
        WHERE p.member_id = $1
        ORDER BY p.received_on DESC, p.created_at DESC`,
      [memberId],
    ),
  ]);

  const contributions: Contribution[] = contribRes.rows.map((row) => ({
    id: row.id,
    contributionNo: row.contribution_no,
    memberId: row.member_id,
    memberNo: row.member_no,
    memberName: row.member_name,
    category: row.category,
    payerName: row.payer_name,
    note: row.note,
    amountCentavos: Number(row.amount_centavos),
    receivedOn: row.received_on,
    method: row.method,
    reference: row.reference,
    journalEntryId: row.journal_entry_id,
    receivedBy: row.received_by,
    receivedByName: row.received_by_name,
    voidedAt: row.voided_at ? toIso(row.voided_at) : null,
    voidReason: row.void_reason,
    createdAt: toIso(row.created_at),
  }));

  const payments: StatementPayment[] = payRes.rows.map((row) => ({
    id: row.id,
    paymentNo: row.payment_no,
    loanNo: row.loan_no,
    amountCentavos: Number(row.amount_centavos),
    receivedOn: row.received_on,
    method: row.method,
    reference: row.reference,
    allocation: {
      principal: Number(row.allocation?.principal ?? 0),
      interest: Number(row.allocation?.interest ?? 0),
      penalty: Number(row.allocation?.penalty ?? 0),
    },
    voidedAt: row.voided_at ? toIso(row.voided_at) : null,
    voidReason: row.void_reason,
  }));

  const scheduleByLoan = await loadSchedules(
    db,
    loanRes.rows.map((l) => l.id),
  );

  const loans: StatementLoan[] = loanRes.rows.map((row) => {
    let outstandingPrincipalCentavos = 0;
    let outstandingInterestCentavos = 0;
    let outstandingPenaltyCentavos = 0;
    let totalOutstandingCentavos = 0;
    let totalPaidCentavos = 0;
    let isOverdue = false;
    let overdueCount = 0;

    // Only live/paid loans carry balances; rejected, pending, voided = zero.
    if (row.status === 'active' || row.status === 'fully_paid') {
      const schedule = assessSchedulePenalties(
        scheduleByLoan.get(row.id) ?? [],
        asOfDate,
        Number(row.grace_days),
        Number(row.penalty_rate_pct),
      );
      const balances = computeLoanBalances(schedule, asOfDate, Number(row.grace_days));
      outstandingPrincipalCentavos = balances.outstandingPrincipalCentavos;
      outstandingInterestCentavos = balances.outstandingInterestCentavos;
      outstandingPenaltyCentavos = balances.outstandingPenaltyCentavos;
      totalOutstandingCentavos = balances.totalOutstandingCentavos;
      totalPaidCentavos = balances.totalPaidCentavos;
      if (row.status === 'active') {
        isOverdue = balances.isOverdue;
        overdueCount = balances.overdueCount;
      }
    }

    return {
      id: row.id,
      loanNo: row.loan_no,
      principalCentavos: Number(row.principal_centavos),
      interestRatePct: Number(row.interest_rate_pct),
      interestCentavos: Number(row.interest_centavos),
      termMonths: Number(row.term_months),
      purpose: row.purpose,
      status: row.status,
      issuedOn: row.issued_on,
      maturityOn: row.maturity_on,
      voidReason: row.void_reason,
      outstandingPrincipalCentavos,
      outstandingInterestCentavos,
      outstandingPenaltyCentavos,
      totalOutstandingCentavos,
      totalPaidCentavos,
      isOverdue,
      overdueCount,
    };
  });

  let contributedCentavos = 0;
  for (const c of contributions) {
    if (!c.voidedAt) contributedCentavos += c.amountCentavos;
  }

  let loansReceivedCentavos = 0;
  let outstandingPrincipalCentavos = 0;
  let outstandingInterestCentavos = 0;
  let outstandingPenaltyCentavos = 0;
  let totalOutstandingCentavos = 0;
  for (const l of loans) {
    if (l.status === 'active' || l.status === 'fully_paid') {
      loansReceivedCentavos += l.principalCentavos;
    }
    outstandingPrincipalCentavos += l.outstandingPrincipalCentavos;
    outstandingInterestCentavos += l.outstandingInterestCentavos;
    outstandingPenaltyCentavos += l.outstandingPenaltyCentavos;
    totalOutstandingCentavos += l.totalOutstandingCentavos;
  }

  let totalRepaidCentavos = 0;
  let principalRepaidCentavos = 0;
  let interestPaidCentavos = 0;
  let penaltyPaidCentavos = 0;
  for (const p of payments) {
    if (p.voidedAt) continue;
    totalRepaidCentavos += p.amountCentavos;
    principalRepaidCentavos += p.allocation.principal;
    interestPaidCentavos += p.allocation.interest;
    penaltyPaidCentavos += p.allocation.penalty;
  }

  return {
    asOfDate,
    member: {
      id: memberRow.id,
      memberNo: memberRow.member_no,
      fullName: memberRow.full_name,
      status: memberRow.status as MemberStatus,
      joinedOn: memberRow.joined_on,
      phone: memberRow.phone,
      address: memberRow.address,
    },
    totals: {
      contributedCentavos,
      loansReceivedCentavos,
      totalRepaidCentavos,
      principalRepaidCentavos,
      interestPaidCentavos,
      penaltyPaidCentavos,
      outstandingPrincipalCentavos,
      outstandingInterestCentavos,
      outstandingPenaltyCentavos,
      totalOutstandingCentavos,
    },
    contributions,
    loans,
    payments,
  };
}
