import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocatePayment,
  buildInstallmentSchedule,
  checkLoanEligibility,
  computeFlatInterestCentavos,
  computeLoanBalances,
  computePatronageCentavos,
  computePenaltyCentavos,
  evaluateSchedule,
  assessSchedulePenalties,
  isBalancedJournal,
  isPatronageOnTime,
  isValidLoanTermMonths,
  patronageRatePct,
  splitCentavosEvenly,
} from '../api/_shared/finance';
import { formatCentavos, pesosToCentavos, wholePesosToCentavos } from '../api/_shared/money';

describe('money conversion helpers', () => {
  it('parses peso strings and numbers to integer centavos', () => {
    assert.equal(pesosToCentavos('1234.56'), 123456);
    assert.equal(pesosToCentavos('₱1,234.56'), 123456);
    assert.equal(pesosToCentavos(' 500 '), 50000);
    assert.equal(pesosToCentavos(1000.1), 100010);
    assert.equal(pesosToCentavos(0.29), 29);
    assert.equal(pesosToCentavos(0), 0);
  });

  it('rejects invalid peso inputs', () => {
    assert.throws(() => pesosToCentavos('abc'));
    assert.throws(() => pesosToCentavos(NaN));
    assert.throws(() => pesosToCentavos(''));
    assert.throws(() => pesosToCentavos('   '));
    assert.throws(() => pesosToCentavos('₱'));
    assert.throws(() => pesosToCentavos('1.234'));
    assert.throws(() => pesosToCentavos(1.005));
    assert.throws(() => pesosToCentavos('1e3'));
    assert.throws(() => pesosToCentavos(Number.MAX_SAFE_INTEGER));
    assert.throws(() => wholePesosToCentavos(12.5));
    assert.throws(() => wholePesosToCentavos(-1));
  });

  it('formats integer centavos with peso symbol and separators', () => {
    assert.equal(formatCentavos(123456), '₱1,234.56');
    assert.equal(formatCentavos(0), '₱0.00');
    assert.equal(formatCentavos(5), '₱0.05');
    assert.equal(formatCentavos(-25000), '-₱250.00');
  });

  it('converts whole pesos accurately', () => {
    assert.equal(wholePesosToCentavos(10000), 1000000);
    assert.equal(wholePesosToCentavos(0), 0);
  });
});

describe('interest and penalty calculations', () => {
  it('computes flat interest in integer centavos without float drift', () => {
    assert.equal(computeFlatInterestCentavos(500000, 5), 25000); // ₱5,000 * 5% = ₱250
    assert.equal(computeFlatInterestCentavos(100000, 0), 0);
    assert.equal(computeFlatInterestCentavos(333333, 3.333), 11110); // rounded to nearest centavo
    assert.equal(computeFlatInterestCentavos(10000, 2.5), 250); // ₱100 * 2.5% = ₱2.50
    assert.equal(computeFlatInterestCentavos(0, 5), 0);
  });

  it('rejects invalid principal or interest rate', () => {
    assert.throws(() => computeFlatInterestCentavos(-100, 5));
    assert.throws(() => computeFlatInterestCentavos(1000, -1));
    assert.throws(() => computeFlatInterestCentavos(100.5, 5));
  });

  it('computes patronage cash refund from interest at 50% before due and 25% on/after', () => {
    assert.equal(computePatronageCentavos(25000, true), 12500);
    assert.equal(computePatronageCentavos(25000, false), 6250);
    assert.equal(computePatronageCentavos(0, true), 0);
    assert.equal(patronageRatePct(true), 50);
    assert.equal(patronageRatePct(false), 25);
    assert.throws(() => computePatronageCentavos(-1, true));
    assert.throws(() => computePatronageCentavos(100.5, false));
  });

  it('treats only payments strictly before the due date as on time', () => {
    assert.equal(isPatronageOnTime('2026-09-30', '2026-10-01'), true);
    assert.equal(isPatronageOnTime('2026-10-01', '2026-10-01'), false);
    assert.equal(isPatronageOnTime('2026-10-02', '2026-10-01'), false);
  });

  it('validates loan terms as multiples of 5 months', () => {
    assert.equal(isValidLoanTermMonths(5), true);
    assert.equal(isValidLoanTermMonths(10), true);
    assert.equal(isValidLoanTermMonths(60), true);
    assert.equal(isValidLoanTermMonths(3), false);
    assert.equal(isValidLoanTermMonths(12), false);
    assert.equal(isValidLoanTermMonths(0), false);
    assert.equal(isValidLoanTermMonths(-5), false);
  });

  it('computes overdue penalty across whole overdue months', () => {
    assert.equal(computePenaltyCentavos(100000, 3, 1), 3000); // ₱1,000 * 3% * 1 mo = ₱30
    assert.equal(computePenaltyCentavos(100000, 3, 2), 6000);
    assert.equal(computePenaltyCentavos(100000, 3, 0), 0);
    assert.equal(computePenaltyCentavos(0, 3, 3), 0);
    assert.equal(computePenaltyCentavos(100000, 0, 3), 0);
  });
});

describe('assessSchedulePenalties', () => {
  const base = {
    installmentNo: 1,
    dueOn: '2026-02-01',
    principalCentavos: 100000,
    interestCentavos: 5000,
    penaltyCentavos: 0,
    paidPrincipalCentavos: 0,
    paidInterestCentavos: 0,
    paidPenaltyCentavos: 0,
  };

  it('does not accrue penalty within grace period', () => {
    assert.equal(assessSchedulePenalties([base], '2026-02-04', 3, 10)[0].penaltyCentavos, 0);
    assert.equal(assessSchedulePenalties([base], '2026-02-01', 3, 10)[0].penaltyCentavos, 0);
  });

  it('accrues 10% per month on unpaid principal + interest after grace', () => {
    const oneMonth = assessSchedulePenalties([base], '2026-02-05', 3, 10)[0];
    assert.equal(oneMonth.penaltyCentavos, 10500); // ₱1,050 * 10%
    const threeMonths = assessSchedulePenalties([base], '2026-05-02', 3, 10)[0];
    assert.equal(threeMonths.penaltyCentavos, 31500);
  });

  it('preserves stored and paid penalty as a floor', () => {
    const stored = { ...base, penaltyCentavos: 20000 };
    assert.equal(
      assessSchedulePenalties([stored], '2026-02-05', 3, 10)[0].penaltyCentavos,
      20000,
    );
    const paid = { ...base, paidPenaltyCentavos: 15000 };
    assert.equal(
      assessSchedulePenalties([paid], '2026-02-05', 3, 10)[0].penaltyCentavos,
      15000,
    );
  });

  it('charges no penalty once principal and interest are paid', () => {
    const paidOff = {
      ...base,
      paidPrincipalCentavos: 100000,
      paidInterestCentavos: 5000,
      paidPenaltyCentavos: 10500,
      penaltyCentavos: 10500,
    };
    assert.equal(
      assessSchedulePenalties([paidOff], '2026-05-02', 3, 10)[0].penaltyCentavos,
      10500,
    );
  });

  it('does not mutate the input schedule', () => {
    const schedule = [base];
    const result = assessSchedulePenalties(schedule, '2026-05-02', 3, 10);
    assert.notEqual(result, schedule);
    assert.notEqual(result[0], base);
    assert.equal(base.penaltyCentavos, 0);
  });
});

describe('splitCentavosEvenly and buildInstallmentSchedule', () => {
  it('splits amounts evenly and places remainder centavos on the last part', () => {
    assert.deepEqual(splitCentavosEvenly(10000, 3), [3333, 3333, 3334]);
    assert.deepEqual(splitCentavosEvenly(100, 4), [25, 25, 25, 25]);
    assert.deepEqual(splitCentavosEvenly(1, 3), [0, 0, 1]);
  });

  it('builds a schedule every 5 months with exact principal and interest sums', () => {
    const schedule = buildInstallmentSchedule({
      principalCentavos: 500000,
      interestCentavos: 25000,
      termMonths: 15,
      issuedOn: '2026-01-31',
    });

    assert.equal(schedule.length, 3);
    assert.equal(schedule[0].dueOn, '2026-06-30');
    assert.equal(schedule[1].dueOn, '2026-11-30');
    assert.equal(schedule[2].dueOn, '2027-04-30');

    const totalPrincipal = schedule.reduce((s, x) => s + x.principalCentavos, 0);
    const totalInterest = schedule.reduce((s, x) => s + x.interestCentavos, 0);
    assert.equal(totalPrincipal, 500000);
    assert.equal(totalInterest, 25000);
    assert.equal(schedule[2].principalCentavos, 166668);
    assert.equal(schedule[2].interestCentavos, 8334);
  });

  it('handles leap year February clamping', () => {
    const schedule = buildInstallmentSchedule({
      principalCentavos: 200000,
      interestCentavos: 10000,
      termMonths: 10,
      issuedOn: '2023-09-30',
    });
    assert.equal(schedule[0].dueOn, '2024-02-29');
    assert.equal(schedule[1].dueOn, '2024-07-30');
  });

  it('rejects terms that are not multiples of 5 months', () => {
    assert.throws(
      () =>
        buildInstallmentSchedule({
          principalCentavos: 100000,
          interestCentavos: 5000,
          termMonths: 3,
          issuedOn: '2026-01-01',
        }),
      /multiple of 5/,
    );
  });
});

describe('evaluateSchedule and computeLoanBalances', () => {
  const baseSchedule = [
    {
      installmentNo: 1,
      dueOn: '2026-02-01',
      principalCentavos: 100000,
      interestCentavos: 5000,
      penaltyCentavos: 0,
      paidPrincipalCentavos: 0,
      paidInterestCentavos: 0,
      paidPenaltyCentavos: 0,
    },
    {
      installmentNo: 2,
      dueOn: '2026-03-01',
      principalCentavos: 100000,
      interestCentavos: 5000,
      penaltyCentavos: 0,
      paidPrincipalCentavos: 0,
      paidInterestCentavos: 0,
      paidPenaltyCentavos: 0,
    },
  ];

  it('respects grace days before marking overdue', () => {
    const onDue = evaluateSchedule(baseSchedule, '2026-02-01', 3);
    assert.equal(onDue[0].status, 'upcoming');
    assert.equal(onDue[0].isOverdue, false);

    const lastGraceDay = evaluateSchedule(baseSchedule, '2026-02-04', 3);
    assert.equal(lastGraceDay[0].isOverdue, false);

    const pastGrace = evaluateSchedule(baseSchedule, '2026-02-05', 3);
    assert.equal(pastGrace[0].status, 'overdue');
    assert.equal(pastGrace[0].isOverdue, true);
    assert.equal(pastGrace[0].overdueDays, 4);
    assert.equal(pastGrace[0].overdueMonths, 1);
    assert.equal(pastGrace[1].isOverdue, false);
  });

  it('marks settled installments as paid and computes remaining balances', () => {
    const schedule = [
      { ...baseSchedule[0], paidPrincipalCentavos: 100000, paidInterestCentavos: 5000 },
      { ...baseSchedule[1], paidInterestCentavos: 5000 },
    ];
    const bal = computeLoanBalances(schedule, '2026-02-15', 3);
    assert.equal(bal.totalPaidCentavos, 110000);
    assert.equal(bal.outstandingPrincipalCentavos, 100000);
    assert.equal(bal.outstandingInterestCentavos, 0);
    assert.equal(bal.totalOutstandingCentavos, 100000);
    assert.equal(bal.isOverdue, false);
    assert.equal(bal.overdueCount, 0);
    assert.equal(bal.nextDueOn, '2026-03-01');
    assert.equal(bal.nextDueCentavos, 100000);

    const evald = evaluateSchedule(schedule, '2026-02-15', 3);
    assert.equal(evald[0].status, 'paid');
    assert.equal(evald[1].status, 'partial');
  });
});

describe('allocatePayment', () => {
  const schedule = [
    {
      installmentNo: 1,
      dueOn: '2026-02-01',
      principalCentavos: 100000,
      interestCentavos: 5000,
      penaltyCentavos: 2000,
      paidPrincipalCentavos: 0,
      paidInterestCentavos: 0,
      paidPenaltyCentavos: 0,
    },
    {
      installmentNo: 2,
      dueOn: '2026-03-01',
      principalCentavos: 100000,
      interestCentavos: 5000,
      penaltyCentavos: 0,
      paidPrincipalCentavos: 0,
      paidInterestCentavos: 0,
      paidPenaltyCentavos: 0,
    },
  ];

  it('allocates partial payment in order: penalty → interest → principal', () => {
    const res = allocatePayment(schedule, 10000); // ₱100
    assert.equal(res.penaltyCentavos, 2000);
    assert.equal(res.interestCentavos, 5000);
    assert.equal(res.principalCentavos, 3000);
    assert.equal(res.totalCentavos, 10000);
    assert.equal(res.fullyPaid, false);
    assert.equal(res.perInstallment.length, 1);
    assert.equal(res.perInstallment[0].settled, false);
    assert.equal(res.remainingBalanceAfterCentavos, 202000);
  });

  it('spills payment across multiple installments and settles earlier ones', () => {
    const res = allocatePayment(schedule, 120000); // ₱1,200 (covers all of #1 = ₱1,070 + ₱130 of #2)
    assert.equal(res.perInstallment.length, 2);
    assert.equal(res.perInstallment[0].settled, true);
    assert.equal(res.perInstallment[0].totalCentavos, 107000);
    assert.equal(res.perInstallment[1].interestCentavos, 5000);
    assert.equal(res.perInstallment[1].principalCentavos, 8000);
    assert.equal(res.perInstallment[1].settled, false);
    assert.equal(res.penaltyCentavos + res.interestCentavos + res.principalCentavos, 120000);
  });

  it('marks fullyPaid when paying exact total balance', () => {
    const res = allocatePayment(schedule, 212000);
    assert.equal(res.fullyPaid, true);
    assert.equal(res.remainingBalanceAfterCentavos, 0);
    assert.equal(res.perInstallment[0].settled, true);
    assert.equal(res.perInstallment[1].settled, true);
  });

  it('blocks overpayment and non-positive amounts', () => {
    assert.throws(() => allocatePayment(schedule, 212001), /exceeds/);
    assert.throws(() => allocatePayment(schedule, 0), /greater than zero/);
    assert.throws(() => allocatePayment(schedule, -500), /greater than zero/);
  });

  it('blocks payment on an already fully paid loan', () => {
    const paid = schedule.map((s) => ({
      ...s,
      paidPrincipalCentavos: s.principalCentavos,
      paidInterestCentavos: s.interestCentavos,
      paidPenaltyCentavos: s.penaltyCentavos,
    }));
    assert.throws(() => allocatePayment(paid, 100), /fully paid/);
  });
});

describe('checkLoanEligibility', () => {
  it('allows valid loans within max and available funds', () => {
    assert.deepEqual(
      checkLoanEligibility({
        principalCentavos: 500000,
        maxLoanCentavos: 1000000,
        availableFundsCentavos: 500000,
      }),
      { ok: true },
    );
  });

  it('blocks loans above max loan limit', () => {
    const res = checkLoanEligibility({
      principalCentavos: 1000001,
      maxLoanCentavos: 1000000,
      availableFundsCentavos: 5000000,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'EXCEEDS_MAX');
  });

  it('blocks loans above available funds', () => {
    const res = checkLoanEligibility({
      principalCentavos: 500001,
      maxLoanCentavos: 1000000,
      availableFundsCentavos: 500000,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'INSUFFICIENT_FUNDS');
  });

  it('blocks zero or negative amounts', () => {
    const res = checkLoanEligibility({
      principalCentavos: 0,
      maxLoanCentavos: 1000000,
      availableFundsCentavos: 500000,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'INVALID_AMOUNT');
  });
});

describe('isBalancedJournal', () => {
  it('accepts balanced single-sided journal lines', () => {
    assert.equal(
      isBalancedJournal([
        { account: 'CASH_ON_HAND', debitCentavos: 105000, creditCentavos: 0 },
        { account: 'LOANS_RECEIVABLE', debitCentavos: 0, creditCentavos: 100000 },
        { account: 'INTEREST_INCOME', debitCentavos: 0, creditCentavos: 5000 },
      ]),
      true,
    );
  });

  it('rejects unbalanced, negative, or two-sided lines', () => {
    assert.equal(
      isBalancedJournal([
        { account: 'CASH_ON_HAND', debitCentavos: 100000, creditCentavos: 0 },
        { account: 'MEMBER_CAPITAL', debitCentavos: 0, creditCentavos: 99999 },
      ]),
      false,
    );
    assert.equal(
      isBalancedJournal([
        { account: 'CASH_ON_HAND', debitCentavos: 100, creditCentavos: 100 },
        { account: 'MEMBER_CAPITAL', debitCentavos: 0, creditCentavos: 0 },
      ]),
      false,
    );
    assert.equal(
      isBalancedJournal([
        { account: 'CASH_ON_HAND', debitCentavos: -100, creditCentavos: 0 },
        { account: 'MEMBER_CAPITAL', debitCentavos: 0, creditCentavos: -100 },
      ]),
      false,
    );
    assert.equal(isBalancedJournal([]), false);
  });
});
