import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ACCOUNT_LABELS,
  CHART_OF_ACCOUNTS,
  COLLECTIBLE_CATEGORY_ACCOUNTS,
  COLLECTIBLE_CATEGORY_VALUES,
  INCOME_ACCOUNTS,
  INCOME_CATEGORIES,
  INCOME_CATEGORY_VALUES,
  accountLabel,
  accountMeta,
  collectibleCategoryAccount,
  incomeCategoryAccount,
  incomeCategoryLabel,
  incomeCategoryMeta,
  isIncomeCategory,
} from '../api/_shared/accounts';
import type { ReportsResponse } from '../api/_shared/reports';
import { financialStatementsCsv } from '../api/_lib/reportCsv';

test('chart of accounts codes, labels and sections are consistent', () => {
  const codes = CHART_OF_ACCOUNTS.map((a) => a.code);
  assert.equal(new Set(codes).size, codes.length, 'account codes are unique');
  assert.equal(Object.keys(ACCOUNT_LABELS).length, codes.length, 'every account has a label');
  for (const meta of CHART_OF_ACCOUNTS) {
    assert.equal(ACCOUNT_LABELS[meta.code], meta.label);
    assert.equal(accountLabel(meta.code), meta.label);
    assert.equal(accountMeta(meta.code).section, meta.section);
    assert.ok(meta.label.length > 0, 'labels are non-empty');
  }
  // Paper report order: assets, equity, income, expenses, patronage.
  assert.deepEqual(
    [...new Set(CHART_OF_ACCOUNTS.map((a) => a.section))],
    ['asset', 'equity', 'income', 'expense', 'distribution'],
  );
  assert.match(accountLabel('UNKNOWN_ACCOUNT'), /UNKNOWN_ACCOUNT/);
});

test('income categories map onto the nine paper income accounts', () => {
  assert.equal(INCOME_CATEGORIES.length, 9);
  assert.equal(INCOME_ACCOUNTS.length, 9);
  assert.deepEqual(
    INCOME_CATEGORIES.map((c) => c.account),
    INCOME_ACCOUNTS.map((a) => a.code),
    'categories and income accounts are in the same paper order',
  );
  assert.deepEqual(
    INCOME_CATEGORIES.map((c) => c.label),
    INCOME_ACCOUNTS.map((a) => a.label),
    'category labels match income account labels',
  );
  for (const category of INCOME_CATEGORIES) {
    assert.equal(incomeCategoryAccount(category.value), category.account);
    assert.equal(incomeCategoryMeta(category.value).account, category.account);
    assert.equal(accountMeta(category.account).section, 'income');
    assert.equal(incomeCategoryLabel(category.value), category.label);
    assert.equal(isIncomeCategory(category.value), true);
  }
  assert.equal(isIncomeCategory('not_a_category'), false);
  assert.equal(isIncomeCategory(null), false);
  assert.equal(incomeCategoryLabel('not_a_category'), 'not_a_category');
});

test('collectible categories reuse income categories and accounts', () => {
  assert.deepEqual(COLLECTIBLE_CATEGORY_VALUES, INCOME_CATEGORY_VALUES);
  for (const category of INCOME_CATEGORIES) {
    assert.equal(collectibleCategoryAccount(category.value), category.account);
    assert.equal(COLLECTIBLE_CATEGORY_ACCOUNTS[category.value], category.account);
  }
});

test('financialStatementsCsv reproduces the paper report layout and deficit wording', () => {
  const report = {
    statements: {
      period: { from: '2026-12-01', to: '2026-12-23' },
      asOfDate: '2026-12-23',
      income: {
        lines: [
          { account: 'DONATIONS_INCOME', label: 'Donations', amountCentavos: 404700 },
          { account: 'INTEREST_INCOME', label: 'Interest Income', amountCentavos: 5206300 },
        ],
        totalIncomeCentavos: 6239000,
      },
      expenses: {
        totalCentavos: 4389000,
        byCategory: [{ category: 'Livelihood supplies', amountCentavos: 1850000 }],
      },
      patronageDistributedCentavos: 2583100,
      surplusBeforePatronageCentavos: 1850000,
      netResultAfterDistributionCentavos: -733100,
      totalExpensesAndDistributionCentavos: 6972100,
      position: {
        cashOnHandCentavos: 7986400,
        loansReceivableCentavos: 0,
        otherCollectiblesCentavos: 684800,
        collectiblesAndReceivablesCentavos: 684800,
        totalAssetsCentavos: 8671200,
        beginningCapitalCentavos: 9404300,
        netResultCentavos: -733100,
        capitalAdditionsCentavos: 0,
        endingFundBalanceCentavos: 8671200,
        balanced: true,
      },
      trialBalance: {
        rows: [
          {
            account: 'CASH_ON_HAND',
            label: 'Cash on Hand',
            section: 'asset',
            debitCentavos: 7986400,
            creditCentavos: 0,
          },
          {
            account: 'BEGINNING_CAPITAL',
            label: 'Beginning Capital',
            section: 'equity',
            debitCentavos: 0,
            creditCentavos: 9404300,
          },
        ],
        totalDebitCentavos: 15643300,
        totalCreditCentavos: 15643300,
        balanced: true,
      },
    },
  } as unknown as ReportsResponse;

  const csv = financialStatementsCsv(report);
  assert.ok(csv.startsWith('\uFEFF'), 'UTF-8 BOM for Excel');
  assert.ok(csv.includes('\r\n'), 'CRLF line endings');
  // Strip BOM for line checks
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');

  for (const row of [
    'Hiusa Fund - Financial Statements',
    'Period,2026-12-01 to 2026-12-23',
    'As of,2026-12-23',
    'Beginning Capital,94043.00',
    'Statement of Income',
    'Donations,4047.00',
    'Interest Income,52063.00',
    'TOTAL INCOME,62390.00',
    'Expenses and Patronage',
    'Total Expenses,43890.00',
    '\'- Livelihood supplies,18500.00',
    'Patronage Distributed to Members,25831.00',
    'TOTAL EXPENSES AND DISTRIBUTION,69721.00',
    'Surplus Before Patronage,18500.00',
    'Less: Patronage Distributed,25831.00',
    'Net Deficit After Distribution,-7331.00',
    'Statement of Financial Position',
    'Cash on Hand,79864.00',
    'Collectibles / Receivables,6848.00',
    'TOTAL ASSETS,86712.00',
    'Less: Net Deficit After Distribution,-7331.00',
    'ENDING FUND BALANCE,86712.00',
    'Books balanced,YES',
    'Trial Balance',
    'Cash on Hand,79864.00,',
    'Beginning Capital,,94043.00',
    'TOTAL,156433.00,156433.00',
    'Debit = Credit,YES',
  ]) {
    assert.ok(lines.includes(row), `CSV contains row: ${row}`);
  }
  assert.ok(!csv.includes('Add: Capital additions'), 'zero capital additions are omitted');
});

test('financialStatementsCsv uses surplus wording and shows capital additions', () => {
  const report = {
    statements: {
      period: { from: '2026-12-01', to: '2026-12-23' },
      asOfDate: '2026-12-23',
      income: { lines: [], totalIncomeCentavos: 100000 },
      expenses: { totalCentavos: 0, byCategory: [] },
      patronageDistributedCentavos: 0,
      surplusBeforePatronageCentavos: 100000,
      netResultAfterDistributionCentavos: 100000,
      totalExpensesAndDistributionCentavos: 0,
      position: {
        cashOnHandCentavos: 150000,
        loansReceivableCentavos: 0,
        otherCollectiblesCentavos: 0,
        collectiblesAndReceivablesCentavos: 0,
        totalAssetsCentavos: 150000,
        beginningCapitalCentavos: 0,
        netResultCentavos: 100000,
        capitalAdditionsCentavos: 50000,
        endingFundBalanceCentavos: 150000,
        balanced: true,
      },
      trialBalance: {
        rows: [],
        totalDebitCentavos: 0,
        totalCreditCentavos: 0,
        balanced: true,
      },
    },
  } as unknown as ReportsResponse;

  const csv = financialStatementsCsv(report);
  assert.ok(csv.includes('Net Surplus After Distribution,1000.00'));
  assert.ok(csv.includes('Add: Capital additions,500.00'));
  assert.ok(csv.includes('Add: Net Surplus After Distribution,1000.00'));
});
