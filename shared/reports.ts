// Report shapes + pure aging math — shared by api/, src/, and unit tests.
// All amounts are integer centavos; dates are 'YYYY-MM-DD' (Asia/Manila).

import { evaluateSchedule, type InstallmentState } from './finance';
import type { AccountCode, AccountSection } from './accounts';
import type { Contribution, LoanStatus, MemberStatus, PaymentMethod } from './domain';

export type AgingBucketKey = 'current' | 'days1to30' | 'days31to60' | 'days61to90' | 'days90plus';

export interface AgingBucketMeta {
  key: AgingBucketKey;
  label: string;
  /** Plain ASCII column name for CSV exports. */
  column: string;
}

export const AGING_BUCKETS: readonly AgingBucketMeta[] = [
  { key: 'current', label: 'Current', column: 'Current' },
  { key: 'days1to30', label: '1–30 days', column: '1-30 days' },
  { key: 'days31to60', label: '31–60 days', column: '31-60 days' },
  { key: 'days61to90', label: '61–90 days', column: '61-90 days' },
  { key: 'days90plus', label: '90+ days', column: '90+ days' },
];

export interface AgingBuckets {
  currentCentavos: number;
  days1to30Centavos: number;
  days31to60Centavos: number;
  days61to90Centavos: number;
  days90plusCentavos: number;
  totalCentavos: number;
}

const BUCKET_FIELD: Record<AgingBucketKey, keyof AgingBuckets> = {
  current: 'currentCentavos',
  days1to30: 'days1to30Centavos',
  days31to60: 'days31to60Centavos',
  days61to90: 'days61to90Centavos',
  days90plus: 'days90plusCentavos',
};

export function emptyAgingBuckets(): AgingBuckets {
  return {
    currentCentavos: 0,
    days1to30Centavos: 0,
    days31to60Centavos: 0,
    days61to90Centavos: 0,
    days90plusCentavos: 0,
    totalCentavos: 0,
  };
}

/** Add a positive centavo amount to one bucket and the running total. */
export function addToAgingBucket(
  buckets: AgingBuckets,
  key: AgingBucketKey,
  centavos: number,
): void {
  if (!Number.isInteger(centavos) || centavos <= 0) return;
  buckets[BUCKET_FIELD[key]] += centavos;
  buckets.totalCentavos += centavos;
}

/** Map days past due to an aging bucket (0 or less is current, not overdue). */
export function bucketForOverdueDays(overdueDays: number): AgingBucketKey {
  if (!Number.isFinite(overdueDays) || overdueDays <= 0) return 'current';
  if (overdueDays <= 30) return 'days1to30';
  if (overdueDays <= 60) return 'days31to60';
  if (overdueDays <= 90) return 'days61to90';
  return 'days90plus';
}

/**
 * Bucket every unpaid installment remainder of a loan schedule as of a date.
 * Overdue installments (after the grace period) go into the bucket matching
 * their days past due; everything else is 'current'.
 */
export function computeAgingBuckets(
  schedule: readonly InstallmentState[],
  asOfDate: string,
  graceDays = 0,
): AgingBuckets {
  const buckets = emptyAgingBuckets();
  for (const inst of evaluateSchedule(schedule, asOfDate, graceDays)) {
    if (inst.remainingCentavos <= 0) continue;
    const key = inst.isOverdue ? bucketForOverdueDays(inst.overdueDays) : 'current';
    addToAgingBucket(buckets, key, inst.remainingCentavos);
  }
  return buckets;
}

/** Sum bucket rows (e.g. per-member aging rows → grand totals). */
export function sumAgingBuckets(rows: readonly AgingBuckets[]): AgingBuckets {
  const total = emptyAgingBuckets();
  for (const row of rows) {
    total.currentCentavos += row.currentCentavos;
    total.days1to30Centavos += row.days1to30Centavos;
    total.days31to60Centavos += row.days31to60Centavos;
    total.days61to90Centavos += row.days61to90Centavos;
    total.days90plusCentavos += row.days90plusCentavos;
    total.totalCentavos += row.totalCentavos;
  }
  return total;
}

/** Portion of the bucket total that is past due (everything except 'current'). */
export function overdueTotalCentavos(buckets: AgingBuckets): number {
  return buckets.totalCentavos - buckets.currentCentavos;
}

export interface ReportPeriod {
  from: string;
  to: string;
}

export interface StatementLine {
  account: AccountCode;
  label: string;
  amountCentavos: number;
}

/** Statement of Income for the period: one line per income account + total. */
export interface IncomeStatement {
  lines: StatementLine[];
  totalIncomeCentavos: number;
}

export interface ExpenseCategoryLine {
  category: string;
  amountCentavos: number;
}

/** Expenses for the period: ledger total + breakdown by expense category. */
export interface ExpensesSummary {
  totalCentavos: number;
  byCategory: ExpenseCategoryLine[];
}

/**
 * Statement of Financial Position at the end of the period.
 * Assets (cash + loans receivable + other collectibles) must equal the fund
 * balance: beginning capital + net result for the period.
 */
export interface FinancialPosition {
  cashOnHandCentavos: number;
  loansReceivableCentavos: number;
  otherCollectiblesCentavos: number;
  collectiblesAndReceivablesCentavos: number;
  totalAssetsCentavos: number;
  beginningCapitalCentavos: number;
  /** Net result for the period (after patronage distribution). */
  netResultCentavos: number;
  /** Capital / adjustments recorded during the period (e.g. the opening entry on an all-time report). */
  capitalAdditionsCentavos: number;
  endingFundBalanceCentavos: number;
  balanced: boolean;
}

export interface TrialBalanceRow {
  account: string;
  label: string;
  section: AccountSection;
  debitCentavos: number;
  creditCentavos: number;
}

/** Cumulative debit/credit balances of every account with activity, as of the period end. */
export interface TrialBalance {
  rows: TrialBalanceRow[];
  totalDebitCentavos: number;
  totalCreditCentavos: number;
  balanced: boolean;
}

/**
 * The paper-report financial statements for a period, derived from the
 * double-entry journal using the aligned chart of accounts.
 */
export interface FinancialStatements {
  period: ReportPeriod;
  asOfDate: string;
  income: IncomeStatement;
  expenses: ExpensesSummary;
  patronageDistributedCentavos: number;
  /** total income − total expenses */
  surplusBeforePatronageCentavos: number;
  /** surplus before patronage − patronage distributed (negative = net deficit) */
  netResultAfterDistributionCentavos: number;
  totalExpensesAndDistributionCentavos: number;
  position: FinancialPosition;
  trialBalance: TrialBalance;
}

export interface LoanPortfolioSummary {
  activeLoanCount: number;
  fullyPaidLoanCount: number;
  outstandingPrincipalCentavos: number;
  outstandingInterestCentavos: number;
  outstandingPenaltyCentavos: number;
  totalOutstandingCentavos: number;
  overdueLoanCount: number;
  overdueMemberCount: number;
}

export interface AgingMemberRow extends AgingBuckets {
  memberId: string;
  memberNo: string;
  memberName: string;
  activeLoanCount: number;
  overdueLoanCount: number;
  oldestOverdueDays: number;
}

export interface OverdueLoanRow extends AgingBuckets {
  loanId: string;
  loanNo: string;
  memberId: string;
  memberNo: string;
  memberName: string;
  issuedOn: string;
  maturityOn: string | null;
  overdueInstallments: number;
  oldestOverdueDays: number;
  outstandingPrincipalCentavos: number;
  outstandingInterestCentavos: number;
  outstandingPenaltyCentavos: number;
  outstandingTotalCentavos: number;
}

export interface ReportsResponse {
  asOfDate: string;
  period: ReportPeriod;
  /** Paper-aligned financial statements derived from the journal. */
  statements: FinancialStatements;
  portfolio: LoanPortfolioSummary;
  agingTotals: AgingBuckets;
  agingByMember: AgingMemberRow[];
  overdueLoans: OverdueLoanRow[];
}

export interface StatementLoan {
  id: string;
  loanNo: string;
  principalCentavos: number;
  interestRatePct: number;
  interestCentavos: number;
  termMonths: number;
  purpose: string | null;
  status: LoanStatus;
  issuedOn: string | null;
  maturityOn: string | null;
  voidReason: string | null;
  outstandingPrincipalCentavos: number;
  outstandingInterestCentavos: number;
  outstandingPenaltyCentavos: number;
  totalOutstandingCentavos: number;
  totalPaidCentavos: number;
  isOverdue: boolean;
  overdueCount: number;
}

export interface StatementPayment {
  id: string;
  paymentNo: string;
  loanNo: string;
  amountCentavos: number;
  receivedOn: string;
  method: PaymentMethod;
  reference: string | null;
  allocation: { principal: number; interest: number; penalty: number };
  voidedAt: string | null;
  voidReason: string | null;
}

export interface MemberStatementTotals {
  contributedCentavos: number;
  loansReceivedCentavos: number;
  totalRepaidCentavos: number;
  principalRepaidCentavos: number;
  interestPaidCentavos: number;
  penaltyPaidCentavos: number;
  outstandingPrincipalCentavos: number;
  outstandingInterestCentavos: number;
  outstandingPenaltyCentavos: number;
  totalOutstandingCentavos: number;
}

/** Per-member transparency statement — what they put in, borrowed, repaid, still owe. */
export interface MemberStatement {
  asOfDate: string;
  member: {
    id: string;
    memberNo: string;
    fullName: string;
    status: MemberStatus;
    joinedOn: string;
    phone: string | null;
    address: string | null;
  };
  totals: MemberStatementTotals;
  contributions: Contribution[];
  loans: StatementLoan[];
  payments: StatementPayment[];
}
