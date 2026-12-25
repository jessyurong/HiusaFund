// Pure integer-centavo lending math — shared by api/, src/, and unit tests.
// Never store or accumulate floats of pesos; all amounts are integer centavos.

import { addDays, addMonths, monthsBetween } from './dates';

/** Loan installments are due every 5 months, and terms are multiples of 5 months. */
export const LOAN_INSTALLMENT_INTERVAL_MONTHS = 5;

/** Cash patronage refund rates based on repayment timing. */
export const PATRONAGE_ON_TIME_RATE_PCT = 50;
export const PATRONAGE_LATE_RATE_PCT = 25;

export interface ScheduleInput {
  principalCentavos: number;
  interestCentavos: number;
  termMonths: number;
  issuedOn: string; // YYYY-MM-DD (Asia/Manila)
}

export interface ScheduledInstallment {
  installmentNo: number;
  dueOn: string;
  principalCentavos: number;
  interestCentavos: number;
}

export interface InstallmentState {
  id?: string;
  installmentNo: number;
  dueOn: string;
  principalCentavos: number;
  interestCentavos: number;
  penaltyCentavos: number;
  paidPrincipalCentavos: number;
  paidInterestCentavos: number;
  paidPenaltyCentavos: number;
  settledAt?: string | null;
}

export type InstallmentStatus = 'paid' | 'partial' | 'upcoming' | 'overdue';

export interface InstallmentWithStatus extends InstallmentState {
  totalDueCentavos: number;
  totalPaidCentavos: number;
  remainingPrincipalCentavos: number;
  remainingInterestCentavos: number;
  remainingPenaltyCentavos: number;
  remainingCentavos: number;
  status: InstallmentStatus;
  isOverdue: boolean;
  overdueDays: number;
  overdueMonths: number;
}

export interface LoanBalances {
  outstandingPrincipalCentavos: number;
  outstandingInterestCentavos: number;
  outstandingPenaltyCentavos: number;
  totalOutstandingCentavos: number;
  totalPaidCentavos: number;
  isOverdue: boolean;
  overdueCount: number;
  nextDueOn: string | null;
  nextDueCentavos: number;
}

export interface InstallmentAllocation {
  installmentNo: number;
  penaltyCentavos: number;
  interestCentavos: number;
  principalCentavos: number;
  totalCentavos: number;
  settled: boolean;
}

export interface PaymentAllocationResult {
  totalCentavos: number;
  penaltyCentavos: number;
  interestCentavos: number;
  principalCentavos: number;
  remainingBalanceAfterCentavos: number;
  fullyPaid: boolean;
  perInstallment: InstallmentAllocation[];
}

export interface JournalLineInput {
  account: string;
  debitCentavos: number;
  creditCentavos: number;
}

/**
 * Compute flat interest in integer centavos using milli-percent integer math
 * to avoid floating-point drift (interest_rate_pct is numeric(6,3)).
 * Example: 500000 centavos (₱5,000) * 5% = 25000 centavos (₱250).
 */
export function computeFlatInterestCentavos(
  principalCentavos: number,
  interestRatePct: number,
): number {
  if (!Number.isInteger(principalCentavos) || principalCentavos < 0) {
    throw new Error('Principal must be a non-negative integer in centavos.');
  }
  if (!Number.isFinite(interestRatePct) || interestRatePct < 0) {
    throw new Error('Interest rate must be a non-negative number.');
  }
  const rateMilli = Math.round(interestRatePct * 1000);
  return Math.round((principalCentavos * rateMilli) / 100_000);
}

export function isValidLoanTermMonths(termMonths: number): boolean {
  return (
    Number.isInteger(termMonths) &&
    termMonths > 0 &&
    termMonths % LOAN_INSTALLMENT_INTERVAL_MONTHS === 0
  );
}

/** Patronage rate: 50% if fully paid before due date, 25% if paid on/after. */
export function patronageRatePct(onTime: boolean): number {
  return onTime ? PATRONAGE_ON_TIME_RATE_PCT : PATRONAGE_LATE_RATE_PCT;
}

/** Only a settlement strictly before the due date earns the on-time rate. */
export function isPatronageOnTime(settledOn: string, dueOn: string): boolean {
  return settledOn < dueOn;
}

/** Cash patronage refund in integer centavos from the loan's total interest. */
export function computePatronageCentavos(interestCentavos: number, onTime: boolean): number {
  if (!Number.isInteger(interestCentavos) || interestCentavos < 0) {
    throw new Error('Interest must be a non-negative integer in centavos.');
  }
  const rateMilli = Math.round(patronageRatePct(onTime) * 1000);
  return Math.round((interestCentavos * rateMilli) / 100_000);
}

/**
 * Compute overdue penalty for an unpaid amount across whole overdue months.
 */
export function computePenaltyCentavos(
  unpaidCentavos: number,
  penaltyRatePct: number,
  overdueMonths: number,
): number {
  if (!Number.isInteger(unpaidCentavos) || unpaidCentavos <= 0) return 0;
  if (!Number.isFinite(penaltyRatePct) || penaltyRatePct <= 0) return 0;
  if (!Number.isInteger(overdueMonths) || overdueMonths <= 0) return 0;
  const rateMilli = Math.round(penaltyRatePct * 1000);
  return Math.round((unpaidCentavos * rateMilli * overdueMonths) / 100_000);
}

/**
 * Accrue overdue penalties onto the schedule without mutating the input.
 * Each overdue installment's penalty is the greater of its stored penalty
 * (so already-assessed or paid penalties never shrink) and the computed
 * monthly penalty on its unpaid principal + interest.
 */
export function assessSchedulePenalties(
  schedule: readonly InstallmentState[],
  asOfDate: string,
  graceDays: number,
  penaltyRatePct: number,
): InstallmentState[] {
  return schedule.map((inst) => {
    const remainingPrincipal = Math.max(0, inst.principalCentavos - inst.paidPrincipalCentavos);
    const remainingInterest = Math.max(0, inst.interestCentavos - inst.paidInterestCentavos);
    const unpaidBase = remainingPrincipal + remainingInterest;
    const floor = Math.max(inst.penaltyCentavos, inst.paidPenaltyCentavos);
    const graceDue = addDays(inst.dueOn, Math.max(0, graceDays));
    if (unpaidBase <= 0 || asOfDate <= graceDue || !Number.isFinite(penaltyRatePct) || penaltyRatePct <= 0) {
      return floor === inst.penaltyCentavos ? inst : { ...inst, penaltyCentavos: floor };
    }
    const overdueMonths = Math.max(1, monthsBetween(inst.dueOn, asOfDate));
    const computed = computePenaltyCentavos(unpaidBase, penaltyRatePct, overdueMonths);
    const penaltyCentavos = Math.max(floor, computed);
    return penaltyCentavos === inst.penaltyCentavos ? inst : { ...inst, penaltyCentavos };
  });
}

/**
 * Split integer centavos evenly across `parts`, placing any remainder on the
 * final entry so the sum always equals `total` to the exact centavo.
 */
export function splitCentavosEvenly(total: number, parts: number): number[] {
  if (!Number.isInteger(total) || total < 0) {
    throw new Error('Total must be a non-negative integer in centavos.');
  }
  if (!Number.isInteger(parts) || parts <= 0) {
    throw new Error('Parts must be a positive integer.');
  }
  const base = Math.floor(total / parts);
  const remainder = total - base * parts;
  return Array.from({ length: parts }, (_, i) => (i === parts - 1 ? base + remainder : base));
}

/** Build the installment schedule due every 5 months, with Manila due dates. */
export function buildInstallmentSchedule(input: ScheduleInput): ScheduledInstallment[] {
  const { principalCentavos, interestCentavos, termMonths, issuedOn } = input;
  if (!isValidLoanTermMonths(termMonths)) {
    throw new Error(
      `Term months must be a positive multiple of ${LOAN_INSTALLMENT_INTERVAL_MONTHS}.`,
    );
  }
  const installmentCount = termMonths / LOAN_INSTALLMENT_INTERVAL_MONTHS;
  const principals = splitCentavosEvenly(principalCentavos, installmentCount);
  const interests = splitCentavosEvenly(interestCentavos, installmentCount);

  return Array.from({ length: installmentCount }, (_, i) => {
    const installmentNo = i + 1;
    return {
      installmentNo,
      dueOn: addMonths(issuedOn, installmentNo * LOAN_INSTALLMENT_INTERVAL_MONTHS),
      principalCentavos: principals[i],
      interestCentavos: interests[i],
    };
  });
}

function diffDays(fromDate: string, toDate: string): number {
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** Compute remaining amounts and overdue status for each installment. */
export function evaluateSchedule(
  schedule: readonly InstallmentState[],
  asOfDate: string,
  graceDays = 0,
): InstallmentWithStatus[] {
  return [...schedule]
    .sort((a, b) => a.installmentNo - b.installmentNo)
    .map((inst) => {
      const remainingPrincipalCentavos = Math.max(
        0,
        inst.principalCentavos - inst.paidPrincipalCentavos,
      );
      const remainingInterestCentavos = Math.max(
        0,
        inst.interestCentavos - inst.paidInterestCentavos,
      );
      const remainingPenaltyCentavos = Math.max(
        0,
        inst.penaltyCentavos - inst.paidPenaltyCentavos,
      );
      const totalDueCentavos =
        inst.principalCentavos + inst.interestCentavos + inst.penaltyCentavos;
      const totalPaidCentavos =
        inst.paidPrincipalCentavos + inst.paidInterestCentavos + inst.paidPenaltyCentavos;
      const remainingCentavos =
        remainingPrincipalCentavos + remainingInterestCentavos + remainingPenaltyCentavos;

      const graceDue = addDays(inst.dueOn, Math.max(0, graceDays));
      const isOverdue = remainingCentavos > 0 && asOfDate > graceDue;
      const overdueDays = isOverdue ? diffDays(inst.dueOn, asOfDate) : 0;
      const overdueMonths = isOverdue ? Math.max(1, monthsBetween(inst.dueOn, asOfDate)) : 0;

      let status: InstallmentStatus;
      if (remainingCentavos === 0) {
        status = 'paid';
      } else if (isOverdue) {
        status = 'overdue';
      } else if (totalPaidCentavos > 0) {
        status = 'partial';
      } else {
        status = 'upcoming';
      }

      return {
        ...inst,
        totalDueCentavos,
        totalPaidCentavos,
        remainingPrincipalCentavos,
        remainingInterestCentavos,
        remainingPenaltyCentavos,
        remainingCentavos,
        status,
        isOverdue,
        overdueDays,
        overdueMonths,
      };
    });
}

/** Aggregate total balances and overdue summary from evaluated installments. */
export function computeLoanBalances(
  schedule: readonly InstallmentState[],
  asOfDate: string,
  graceDays = 0,
): LoanBalances {
  const evaluated = evaluateSchedule(schedule, asOfDate, graceDays);
  let outstandingPrincipalCentavos = 0;
  let outstandingInterestCentavos = 0;
  let outstandingPenaltyCentavos = 0;
  let totalPaidCentavos = 0;
  let overdueCount = 0;
  let nextDueOn: string | null = null;
  let nextDueCentavos = 0;

  for (const inst of evaluated) {
    outstandingPrincipalCentavos += inst.remainingPrincipalCentavos;
    outstandingInterestCentavos += inst.remainingInterestCentavos;
    outstandingPenaltyCentavos += inst.remainingPenaltyCentavos;
    totalPaidCentavos += inst.totalPaidCentavos;
    if (inst.isOverdue) overdueCount += 1;
    if (inst.remainingCentavos > 0 && nextDueOn === null) {
      nextDueOn = inst.dueOn;
      nextDueCentavos = inst.remainingCentavos;
    }
  }

  return {
    outstandingPrincipalCentavos,
    outstandingInterestCentavos,
    outstandingPenaltyCentavos,
    totalOutstandingCentavos:
      outstandingPrincipalCentavos + outstandingInterestCentavos + outstandingPenaltyCentavos,
    totalPaidCentavos,
    isOverdue: overdueCount > 0,
    overdueCount,
    nextDueOn,
    nextDueCentavos,
  };
}

/**
 * Allocate a payment oldest-installment-first, penalty → interest → principal.
 * Throws if amount <= 0 or exceeds total remaining balance (blocks overpayment).
 */
export function allocatePayment(
  schedule: readonly InstallmentState[],
  amountCentavos: number,
): PaymentAllocationResult {
  if (!Number.isInteger(amountCentavos) || amountCentavos <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  const ordered = [...schedule].sort((a, b) => a.installmentNo - b.installmentNo);
  const totalRemaining = ordered.reduce((sum, inst) => {
    return (
      sum +
      Math.max(0, inst.penaltyCentavos - inst.paidPenaltyCentavos) +
      Math.max(0, inst.interestCentavos - inst.paidInterestCentavos) +
      Math.max(0, inst.principalCentavos - inst.paidPrincipalCentavos)
    );
  }, 0);

  if (totalRemaining <= 0) {
    throw new Error('This loan is already fully paid.');
  }
  if (amountCentavos > totalRemaining) {
    throw new Error('Payment exceeds the remaining loan balance.');
  }

  let left = amountCentavos;
  let penaltyTotal = 0;
  let interestTotal = 0;
  let principalTotal = 0;
  const perInstallment: InstallmentAllocation[] = [];

  for (const inst of ordered) {
    if (left <= 0) break;

    const remPenalty = Math.max(0, inst.penaltyCentavos - inst.paidPenaltyCentavos);
    const remInterest = Math.max(0, inst.interestCentavos - inst.paidInterestCentavos);
    const remPrincipal = Math.max(0, inst.principalCentavos - inst.paidPrincipalCentavos);
    const remTotal = remPenalty + remInterest + remPrincipal;
    if (remTotal === 0) continue;

    const payPenalty = Math.min(left, remPenalty);
    left -= payPenalty;

    const payInterest = Math.min(left, remInterest);
    left -= payInterest;

    const payPrincipal = Math.min(left, remPrincipal);
    left -= payPrincipal;

    const total = payPenalty + payInterest + payPrincipal;
    penaltyTotal += payPenalty;
    interestTotal += payInterest;
    principalTotal += payPrincipal;

    perInstallment.push({
      installmentNo: inst.installmentNo,
      penaltyCentavos: payPenalty,
      interestCentavos: payInterest,
      principalCentavos: payPrincipal,
      totalCentavos: total,
      settled: total === remTotal,
    });
  }

  const remainingBalanceAfterCentavos = totalRemaining - amountCentavos;

  return {
    totalCentavos: amountCentavos,
    penaltyCentavos: penaltyTotal,
    interestCentavos: interestTotal,
    principalCentavos: principalTotal,
    remainingBalanceAfterCentavos,
    fullyPaid: remainingBalanceAfterCentavos === 0,
    perInstallment,
  };
}

export type EligibilityResult =
  | { ok: true }
  | { ok: false; code: 'INVALID_AMOUNT' | 'EXCEEDS_MAX' | 'INSUFFICIENT_FUNDS'; message: string };

/** Enforce maximum loan limit and available revolving fund balance. */
export function checkLoanEligibility(input: {
  principalCentavos: number;
  maxLoanCentavos: number;
  availableFundsCentavos: number;
}): EligibilityResult {
  const { principalCentavos, maxLoanCentavos, availableFundsCentavos } = input;
  if (!Number.isInteger(principalCentavos) || principalCentavos <= 0) {
    return {
      ok: false,
      code: 'INVALID_AMOUNT',
      message: 'Loan amount must be greater than zero.',
    };
  }
  if (principalCentavos > maxLoanCentavos) {
    return {
      ok: false,
      code: 'EXCEEDS_MAX',
      message: 'Loan amount exceeds the maximum allowed loan.',
    };
  }
  if (principalCentavos > availableFundsCentavos) {
    return {
      ok: false,
      code: 'INSUFFICIENT_FUNDS',
      message: 'Insufficient available funds for this loan.',
    };
  }
  return { ok: true };
}

/** Verify double-entry journal lines are valid and balanced (debits === credits). */
export function isBalancedJournal(lines: readonly JournalLineInput[]): boolean {
  if (lines.length < 2) return false;
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    if (
      !Number.isInteger(line.debitCentavos) ||
      !Number.isInteger(line.creditCentavos) ||
      line.debitCentavos < 0 ||
      line.creditCentavos < 0
    ) {
      return false;
    }
    if (line.debitCentavos > 0 && line.creditCentavos > 0) return false;
    debit += line.debitCentavos;
    credit += line.creditCentavos;
  }
  return debit > 0 && debit === credit;
}
