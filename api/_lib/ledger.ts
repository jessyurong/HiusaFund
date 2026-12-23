import type { Queryable } from './db';
import { nextNo } from './codes';
import { isBalancedJournal, type JournalLineInput } from '../_shared/finance';
import type { Settings } from '../_shared/domain';

export interface SettingsRow {
  id: string;
  effective_from: string;
  interest_rate_pct: number;
  penalty_rate_pct: number;
  grace_days: number;
  max_loan_centavos: number;
  attendance_required_count: number;
  attendance_window_size: number;
  count_late_as_present: boolean;
  count_excused_as_present: boolean;
  membership_fee_centavos: number;
  monthly_dues_centavos: number;
  monthly_dues_due_day: number;
  absence_penalty_centavos: number;
  new_member_required_meetings: number;
  note: string | null;
  created_by: string | null;
  created_at: Date | string;
}

export function mapSettings(row: SettingsRow): Settings {
  return {
    id: row.id,
    effectiveFrom: row.effective_from,
    interestRatePct: Number(row.interest_rate_pct),
    penaltyRatePct: Number(row.penalty_rate_pct),
    graceDays: Number(row.grace_days),
    maxLoanCentavos: Number(row.max_loan_centavos),
    attendanceRequiredCount: Number(row.attendance_required_count),
    attendanceWindowSize: Number(row.attendance_window_size),
    countLateAsPresent: Boolean(row.count_late_as_present),
    countExcusedAsPresent: Boolean(row.count_excused_as_present),
    membershipFeeCentavos: Number(row.membership_fee_centavos),
    monthlyDuesCentavos: Number(row.monthly_dues_centavos),
    monthlyDuesDueDay: Number(row.monthly_dues_due_day),
    absencePenaltyCentavos: Number(row.absence_penalty_centavos),
    newMemberRequiredMeetings: Number(row.new_member_required_meetings),
    note: row.note,
    createdBy: row.created_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/** Current CASH_ON_HAND balance derived from the double-entry journal. */
export async function getAvailableFundsCentavos(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ balance: number }>(
    `SELECT COALESCE(SUM(debit_centavos - credit_centavos), 0)::bigint AS balance
       FROM journal_lines
      WHERE account = 'CASH_ON_HAND'`,
  );
  return Number(rows[0].balance);
}

/** Latest settings row effective on or before `asOfDate`. */
export async function getActiveSettings(db: Queryable, asOfDate: string): Promise<SettingsRow | null> {
  const { rows } = await db.query<SettingsRow>(
    `SELECT * FROM settings
      WHERE effective_from <= $1
      ORDER BY effective_from DESC, created_at DESC, id DESC
      LIMIT 1`,
    [asOfDate],
  );
  if (rows.length > 0) return rows[0];
  // Fallback to the earliest seeded settings if issuedOn predates initial seed.
  const fallback = await db.query<SettingsRow>(
    `SELECT * FROM settings ORDER BY effective_from ASC, created_at ASC, id ASC LIMIT 1`,
  );
  return fallback.rows[0] ?? null;
}

export interface PostJournalInput {
  entryType:
    | 'contribution'
    | 'loan_disbursement'
    | 'payment'
    | 'penalty_accrual'
    | 'adjustment'
    | 'void_reversal'
    | 'collectible_charge'
    | 'collectible_payment'
    | 'expense'
    | 'patronage_distribution'
    | 'opening_balance';
  occurredOn: string;
  memo?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  createdBy: string;
  lines: JournalLineInput[];
}

/**
 * Post a balanced double-entry journal entry inside the caller's transaction.
 * Rejects unbalanced or malformed entries before writing.
 */
export async function postJournalEntry(db: Queryable, input: PostJournalInput): Promise<string> {
  const nonZeroLines = input.lines.filter(
    (line) => line.debitCentavos > 0 || line.creditCentavos > 0,
  );
  if (!isBalancedJournal(nonZeroLines)) {
    throw new Error('Journal entry is not balanced.');
  }

  const entryNo = await nextNo(db, 'entry_no_seq', 'JE');
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO journal_entries (entry_no, entry_type, occurred_on, memo, reference_type, reference_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      entryNo,
      input.entryType,
      input.occurredOn,
      input.memo ?? null,
      input.referenceType ?? null,
      input.referenceId ?? null,
      input.createdBy,
    ],
  );
  const journalEntryId = rows[0].id;

  for (const line of nonZeroLines) {
    await db.query(
      `INSERT INTO journal_lines (journal_entry_id, account, debit_centavos, credit_centavos)
       VALUES ($1, $2, $3, $4)`,
      [journalEntryId, line.account, line.debitCentavos, line.creditCentavos],
    );
  }

  return journalEntryId;
}

export function extractIdempotencyKey(
  reqHeader: string | string[] | undefined,
  bodyValue: unknown,
): string | null {
  const raw =
    typeof bodyValue === 'string'
      ? bodyValue
      : typeof reqHeader === 'string'
        ? reqHeader
        : '';
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 128);
}

/** Stable advisory lock key to serialize revolving fund balance checks. */
export const FUND_LOCK_KEY = 72401;
