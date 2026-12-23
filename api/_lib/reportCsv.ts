// CSV builders for the downloadable reports (pure functions over report data).

import { incomeCategoryLabel } from '../../shared/accounts';
import type { MemberStatement, ReportsResponse } from '../../shared/reports';
import { csvPesos, toCsv, type CsvValue } from './csv';

/**
 * Financial statements in the organization's paper-report format:
 * beginning capital, statement of income, expenses & patronage, computation
 * of financial result, statement of financial position, and trial balance.
 */
export function financialStatementsCsv(report: ReportsResponse): string {
  const st = report.statements;
  const p = st.position;
  const rows: CsvValue[][] = [
    ['Hiusa Fund - Financial Statements'],
    ['Period', `${st.period.from} to ${st.period.to}`],
    ['As of', st.asOfDate],
    [],
    ['Beginning Capital', csvPesos(p.beginningCapitalCentavos)],
    [],
    ['Statement of Income'],
    ['Item', 'Amount (PHP)'],
  ];
  for (const line of st.income.lines) {
    rows.push([line.label, csvPesos(line.amountCentavos)]);
  }
  rows.push(
    ['TOTAL INCOME', csvPesos(st.income.totalIncomeCentavos)],
    [],
    ['Expenses and Patronage'],
    ['Total Expenses', csvPesos(st.expenses.totalCentavos)],
  );
  for (const cat of st.expenses.byCategory) {
    rows.push([`- ${cat.category}`, csvPesos(cat.amountCentavos)]);
  }
  rows.push(
    ['Patronage Distributed to Members', csvPesos(st.patronageDistributedCentavos)],
    ['TOTAL EXPENSES AND DISTRIBUTION', csvPesos(st.totalExpensesAndDistributionCentavos)],
    [],
    ['Computation of Financial Result'],
    ['Total Income', csvPesos(st.income.totalIncomeCentavos)],
    ['Less: Total Expenses', csvPesos(st.expenses.totalCentavos)],
    ['Surplus Before Patronage', csvPesos(st.surplusBeforePatronageCentavos)],
    ['Less: Patronage Distributed', csvPesos(st.patronageDistributedCentavos)],
    [
      st.netResultAfterDistributionCentavos < 0
        ? 'Net Deficit After Distribution'
        : 'Net Surplus After Distribution',
      csvPesos(st.netResultAfterDistributionCentavos),
    ],
    [],
    ['Statement of Financial Position'],
    ['Assets', 'Amount (PHP)'],
    ['Cash on Hand', csvPesos(p.cashOnHandCentavos)],
    ['Collectibles / Receivables', csvPesos(p.collectiblesAndReceivablesCentavos)],
    ['- Loans receivable', csvPesos(p.loansReceivableCentavos)],
    ['- Other collectibles', csvPesos(p.otherCollectiblesCentavos)],
    ['TOTAL ASSETS', csvPesos(p.totalAssetsCentavos)],
    [],
    ['Capital', 'Amount (PHP)'],
    ['Beginning Capital', csvPesos(p.beginningCapitalCentavos)],
  );
  if (p.capitalAdditionsCentavos !== 0) {
    rows.push(['Add: Capital additions', csvPesos(p.capitalAdditionsCentavos)]);
  }
  rows.push(
    [
      p.netResultCentavos < 0
        ? 'Less: Net Deficit After Distribution'
        : 'Add: Net Surplus After Distribution',
      csvPesos(p.netResultCentavos),
    ],
    ['ENDING FUND BALANCE', csvPesos(p.endingFundBalanceCentavos)],
    ['Books balanced', p.balanced ? 'YES' : 'NO'],
    [],
    ['Trial Balance'],
    ['Account', 'Debit (PHP)', 'Credit (PHP)'],
  );
  for (const row of st.trialBalance.rows) {
    rows.push([
      row.label,
      row.debitCentavos > 0 ? csvPesos(row.debitCentavos) : '',
      row.creditCentavos > 0 ? csvPesos(row.creditCentavos) : '',
    ]);
  }
  rows.push(
    [
      'TOTAL',
      csvPesos(st.trialBalance.totalDebitCentavos),
      csvPesos(st.trialBalance.totalCreditCentavos),
    ],
    ['Debit = Credit', st.trialBalance.balanced ? 'YES' : 'NO'],
  );
  return toCsv(rows);
}

/** Loan aging matrix by member with current / 1–30 / 31–60 / 61–90 / 90+ columns. */
export function agingCsv(report: ReportsResponse): string {
  const rows: CsvValue[][] = [
    ['Hiusa Fund - Loan Aging by Member'],
    ['As of', report.asOfDate],
    [],
    [
      'Member No',
      'Member',
      'Current',
      '1-30 days',
      '31-60 days',
      '61-90 days',
      '90+ days',
      'Total',
      'Active loans',
      'Overdue loans',
      'Oldest overdue (days)',
    ],
  ];

  for (const row of report.agingByMember) {
    rows.push([
      row.memberNo,
      row.memberName,
      csvPesos(row.currentCentavos),
      csvPesos(row.days1to30Centavos),
      csvPesos(row.days31to60Centavos),
      csvPesos(row.days61to90Centavos),
      csvPesos(row.days90plusCentavos),
      csvPesos(row.totalCentavos),
      row.activeLoanCount,
      row.overdueLoanCount,
      row.oldestOverdueDays,
    ]);
  }
  if (report.agingByMember.length === 0) {
    rows.push(['(no active loans)']);
  }

  const totals = report.agingTotals;
  rows.push([
    'TOTAL',
    '',
    csvPesos(totals.currentCentavos),
    csvPesos(totals.days1to30Centavos),
    csvPesos(totals.days31to60Centavos),
    csvPesos(totals.days61to90Centavos),
    csvPesos(totals.days90plusCentavos),
    csvPesos(totals.totalCentavos),
    report.portfolio.activeLoanCount,
    report.portfolio.overdueLoanCount,
    '',
  ]);
  return toCsv(rows);
}

/** One row per overdue loan with day buckets and outstanding components. */
export function overdueLoansCsv(report: ReportsResponse): string {
  const rows: CsvValue[][] = [
    ['Hiusa Fund - Overdue Loans'],
    ['As of', report.asOfDate],
    [],
    [
      'Loan No',
      'Member No',
      'Member',
      'Issued on',
      'Maturity',
      'Overdue installments',
      'Oldest overdue (days)',
      'Outstanding principal',
      'Outstanding interest',
      'Outstanding penalty',
      'Total outstanding',
      '1-30 days',
      '31-60 days',
      '61-90 days',
      '90+ days',
    ],
  ];

  for (const row of report.overdueLoans) {
    rows.push([
      row.loanNo,
      row.memberNo,
      row.memberName,
      row.issuedOn,
      row.maturityOn ?? '',
      row.overdueInstallments,
      row.oldestOverdueDays,
      csvPesos(row.outstandingPrincipalCentavos),
      csvPesos(row.outstandingInterestCentavos),
      csvPesos(row.outstandingPenaltyCentavos),
      csvPesos(row.outstandingTotalCentavos),
      csvPesos(row.days1to30Centavos),
      csvPesos(row.days31to60Centavos),
      csvPesos(row.days61to90Centavos),
      csvPesos(row.days90plusCentavos),
    ]);
  }
  if (report.overdueLoans.length === 0) {
    rows.push(['(no overdue loans)']);
  }
  return toCsv(rows);
}

/** Per-member statement: summary totals + contributions, loans and payments. */
export function memberStatementCsv(statement: MemberStatement): string {
  const { member, totals } = statement;
  const rows: CsvValue[][] = [
    ['Hiusa Fund - Member Statement'],
    ['Member No', member.memberNo],
    ['Member', member.fullName],
    ['Status', member.status],
    ['Joined', member.joinedOn],
    ['As of', statement.asOfDate],
    [],
    ['Summary'],
    ['Item', 'Amount (PHP)'],
    ['Total contributions', csvPesos(totals.contributedCentavos)],
    ['Total loans received', csvPesos(totals.loansReceivedCentavos)],
    ['Total repaid', csvPesos(totals.totalRepaidCentavos)],
    ['- Principal repaid', csvPesos(totals.principalRepaidCentavos)],
    ['- Interest paid', csvPesos(totals.interestPaidCentavos)],
    ['- Penalty paid', csvPesos(totals.penaltyPaidCentavos)],
    ['Outstanding principal', csvPesos(totals.outstandingPrincipalCentavos)],
    ['Outstanding interest', csvPesos(totals.outstandingInterestCentavos)],
    ['Outstanding penalty', csvPesos(totals.outstandingPenaltyCentavos)],
    ['Total outstanding', csvPesos(totals.totalOutstandingCentavos)],
    [],
    ['Contributions'],
    ['Contribution No', 'Date received', 'Category', 'Source', 'Amount (PHP)', 'Method', 'Reference', 'Status'],
  ];
  for (const c of statement.contributions) {
    rows.push([
      c.contributionNo,
      c.receivedOn,
      incomeCategoryLabel(c.category),
      c.memberName ?? c.payerName ?? 'General fund',
      csvPesos(c.amountCentavos),
      c.method,
      c.reference ?? '',
      c.voidedAt ? `VOIDED: ${c.voidReason ?? 'no reason'}` : 'Recorded',
    ]);
  }
  if (statement.contributions.length === 0) rows.push(['(none)']);

  rows.push([]);
  rows.push(['Loans']);
  rows.push([
    'Loan No',
    'Issued on',
    'Maturity',
    'Principal (PHP)',
    'Interest rate (%)',
    'Interest (PHP)',
    'Term (months)',
    'Status',
    'Total outstanding (PHP)',
  ]);
  for (const l of statement.loans) {
    const status =
      l.status === 'voided' && l.voidReason ? `voided: ${l.voidReason}` : l.status;
    rows.push([
      l.loanNo,
      l.issuedOn ?? '',
      l.maturityOn ?? '',
      csvPesos(l.principalCentavos),
      l.interestRatePct,
      csvPesos(l.interestCentavos),
      l.termMonths,
      status,
      csvPesos(l.totalOutstandingCentavos),
    ]);
  }
  if (statement.loans.length === 0) rows.push(['(none)']);

  rows.push([]);
  rows.push(['Payments']);
  rows.push([
    'Receipt No',
    'Date received',
    'Loan No',
    'Amount (PHP)',
    'Principal portion',
    'Interest portion',
    'Penalty portion',
    'Method',
    'Reference',
    'Status',
  ]);
  for (const p of statement.payments) {
    rows.push([
      p.paymentNo,
      p.receivedOn,
      p.loanNo,
      csvPesos(p.amountCentavos),
      csvPesos(p.allocation.principal),
      csvPesos(p.allocation.interest),
      csvPesos(p.allocation.penalty),
      p.method,
      p.reference ?? '',
      p.voidedAt ? `VOIDED: ${p.voidReason ?? 'no reason'}` : 'Recorded',
    ]);
  }
  if (statement.payments.length === 0) rows.push(['(none)']);

  return toCsv(rows);
}
