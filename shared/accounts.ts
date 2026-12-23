// Chart of accounts + income categories, aligned with the organization's paper
// financial report (purok livelihood fund, Philippines).
//
// Pure data/types only — imported by api/, src/, and db/sample.ts.

export type AccountSection = 'asset' | 'equity' | 'income' | 'expense' | 'distribution';

export type AccountCode =
  // Assets
  | 'CASH_ON_HAND'
  | 'LOANS_RECEIVABLE'
  | 'COLLECTIBLES'
  // Equity
  | 'BEGINNING_CAPITAL'
  | 'ADJUSTMENT'
  // Income (credit-normal, grouped as in the paper report)
  | 'DONATIONS_INCOME'
  | 'MONTHLY_DUES_INCOME'
  | 'BAKA_INCOME'
  | 'BABOY_INCOME'
  | 'DISHWASHING_INCOME'
  | 'ABSENCE_PENALTY_INCOME'
  | 'INTEREST_INCOME'
  | 'PENALTY_INCOME'
  | 'MEMBERSHIP_FEE_INCOME'
  // Operating expenses (debit-normal)
  | 'EXPENSES'
  // Distribution to members (debit-normal, presented separately from expenses)
  | 'PATRONAGE_DISTRIBUTED';

export interface AccountMeta {
  code: AccountCode;
  label: string;
  section: AccountSection;
  normalBalance: 'debit' | 'credit';
  /** Display / statement order within the whole chart. */
  order: number;
}

/**
 * The chart of accounts in financial-statement order: assets, equity, income
 * (in the paper report's line order), operating expenses, then patronage.
 */
export const CHART_OF_ACCOUNTS: readonly AccountMeta[] = [
  { code: 'CASH_ON_HAND', label: 'Cash on Hand', section: 'asset', normalBalance: 'debit', order: 10 },
  { code: 'LOANS_RECEIVABLE', label: 'Loans Receivable', section: 'asset', normalBalance: 'debit', order: 20 },
  { code: 'COLLECTIBLES', label: 'Collectibles / Receivables', section: 'asset', normalBalance: 'debit', order: 30 },

  { code: 'BEGINNING_CAPITAL', label: 'Beginning Capital', section: 'equity', normalBalance: 'credit', order: 110 },
  { code: 'ADJUSTMENT', label: 'Fund Adjustments', section: 'equity', normalBalance: 'credit', order: 120 },

  { code: 'DONATIONS_INCOME', label: 'Donations', section: 'income', normalBalance: 'credit', order: 210 },
  { code: 'MONTHLY_DUES_INCOME', label: 'Monthly Dues', section: 'income', normalBalance: 'credit', order: 220 },
  { code: 'BAKA_INCOME', label: 'Baka/Head', section: 'income', normalBalance: 'credit', order: 230 },
  { code: 'BABOY_INCOME', label: 'Baboy/Head', section: 'income', normalBalance: 'credit', order: 240 },
  { code: 'DISHWASHING_INCOME', label: 'Dishwashing', section: 'income', normalBalance: 'credit', order: 250 },
  { code: 'ABSENCE_PENALTY_INCOME', label: 'Absence Penalties', section: 'income', normalBalance: 'credit', order: 260 },
  { code: 'INTEREST_INCOME', label: 'Interest Income', section: 'income', normalBalance: 'credit', order: 270 },
  { code: 'PENALTY_INCOME', label: 'Loan Penalties', section: 'income', normalBalance: 'credit', order: 280 },
  { code: 'MEMBERSHIP_FEE_INCOME', label: 'Membership Fee', section: 'income', normalBalance: 'credit', order: 290 },

  { code: 'EXPENSES', label: 'Expenses', section: 'expense', normalBalance: 'debit', order: 310 },
  { code: 'PATRONAGE_DISTRIBUTED', label: 'Patronage Distributed', section: 'distribution', normalBalance: 'debit', order: 320 },
];

export const ACCOUNT_LABELS: Record<AccountCode, string> = Object.fromEntries(
  CHART_OF_ACCOUNTS.map((a) => [a.code, a.label]),
) as Record<AccountCode, string>;

export function accountLabel(code: string): string {
  return (ACCOUNT_LABELS as Record<string, string>)[code] ?? code;
}

export function accountMeta(code: AccountCode): AccountMeta {
  const found = CHART_OF_ACCOUNTS.find((a) => a.code === code);
  if (!found) throw new Error(`Unknown account: ${code}`);
  return found;
}

export const INCOME_ACCOUNTS: readonly AccountMeta[] = CHART_OF_ACCOUNTS.filter(
  (a) => a.section === 'income',
);

// ---------- income categories (receipts / collectibles) ----------

export type IncomeCategory =
  | 'donation'
  | 'monthly_dues'
  | 'baka_head'
  | 'baboy_head'
  | 'dishwashing'
  | 'absence_penalty'
  | 'interest_income'
  | 'penalty_income'
  | 'membership_fee';

export interface IncomeCategoryMeta {
  value: IncomeCategory;
  label: string;
  /** Income account credited when money is received (or charged on account). */
  account: AccountCode;
}

export const INCOME_CATEGORIES: readonly IncomeCategoryMeta[] = [
  { value: 'donation', label: 'Donations', account: 'DONATIONS_INCOME' },
  { value: 'monthly_dues', label: 'Monthly Dues', account: 'MONTHLY_DUES_INCOME' },
  { value: 'baka_head', label: 'Baka/Head', account: 'BAKA_INCOME' },
  { value: 'baboy_head', label: 'Baboy/Head', account: 'BABOY_INCOME' },
  { value: 'dishwashing', label: 'Dishwashing', account: 'DISHWASHING_INCOME' },
  { value: 'absence_penalty', label: 'Absence Penalties', account: 'ABSENCE_PENALTY_INCOME' },
  { value: 'interest_income', label: 'Interest Income', account: 'INTEREST_INCOME' },
  { value: 'penalty_income', label: 'Loan Penalties', account: 'PENALTY_INCOME' },
  { value: 'membership_fee', label: 'Membership Fee', account: 'MEMBERSHIP_FEE_INCOME' },
];

export type CollectibleCategory = IncomeCategory;

export const INCOME_CATEGORY_VALUES: readonly IncomeCategory[] = INCOME_CATEGORIES.map(
  (c) => c.value,
);

export function isIncomeCategory(value: unknown): value is IncomeCategory {
  return typeof value === 'string' && (INCOME_CATEGORY_VALUES as readonly string[]).includes(value);
}

export function incomeCategoryMeta(category: IncomeCategory): IncomeCategoryMeta {
  const found = INCOME_CATEGORIES.find((c) => c.value === category);
  if (!found) throw new Error(`Unknown income category: ${category}`);
  return found;
}

export function incomeCategoryLabel(category: string): string {
  return INCOME_CATEGORIES.find((c) => c.value === category)?.label ?? category;
}

/** Income account credited for a receipt of this category. */
export function incomeCategoryAccount(category: IncomeCategory): AccountCode {
  return incomeCategoryMeta(category).account;
}

// ---------- collectibles (amounts owed to the fund) ----------

export const COLLECTIBLE_CATEGORY_VALUES: readonly CollectibleCategory[] = INCOME_CATEGORY_VALUES;

export const COLLECTIBLE_CATEGORY_ACCOUNTS: Record<CollectibleCategory, AccountCode> =
  Object.fromEntries(INCOME_CATEGORIES.map((c) => [c.value, c.account])) as Record<
    CollectibleCategory,
    AccountCode
  >;

export function collectibleCategoryAccount(category: CollectibleCategory): AccountCode {
  return COLLECTIBLE_CATEGORY_ACCOUNTS[category];
}
