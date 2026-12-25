import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { pool } from '../../_lib/db';
import { handler, json, requireMethod } from '../../_lib/http';
import { parseLimit, parseOffset } from '../../_lib/validate';
import { incomeCategoryLabel, type IncomeCategory } from '../../_shared/accounts';
import type { FinanceHistoryEntry, PaymentMethod } from '../../_shared/domain';

interface HistoryRow {
  id: string;
  entry_no: string;
  entry_type: string;
  occurred_on: string;
  memo: string | null;
  created_at: Date | string;
  recorded_by: string;
  cash_centavos: string;
  contribution_no: string | null;
  category: string | null;
  payer_name: string | null;
  contribution_method: string | null;
  contribution_reference: string | null;
  contribution_note: string | null;
  expense_no: string | null;
  expense_category: string | null;
  description: string | null;
  payee: string | null;
  expense_method: string | null;
  expense_reference: string | null;
  expense_note: string | null;
  distribution_no: string | null;
  patron_member_name: string | null;
  patron_method: string | null;
  patron_reference: string | null;
  patron_note: string | null;
  patron_batch_no: string | null;
  patron_batch_count: number | null;
  patron_batch_method: string | null;
  patron_batch_reference: string | null;
  patron_batch_note: string | null;
  patron_period_start: string | null;
  patron_period_end: string | null;
  payment_no: string | null;
  payment_method: string | null;
  payment_reference: string | null;
  payment_loan_no: string | null;
  loan_no: string | null;
  loan_member_no: string | null;
  loan_member_name: string | null;
  loan_purpose: string | null;
  collectible_payment_no: string | null;
  collectible_payment_method: string | null;
  collectible_payment_reference: string | null;
  collectible_member_no: string | null;
  collectible_member_name: string | null;
}

const VALID_METHODS: readonly PaymentMethod[] = ['cash', 'gcash', 'bank'];

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function asMethod(value: string | null): PaymentMethod | null {
  return value && VALID_METHODS.includes(value as PaymentMethod) ? (value as PaymentMethod) : null;
}

function asDate(value: string): string {
  return String(value).slice(0, 10);
}

function openingNote(memo: string | null): string | null {
  if (!memo || memo === 'Opening balance') return null;
  if (memo.startsWith('Opening balance: ')) return memo.slice('Opening balance: '.length);
  return memo;
}

function mapEntry(row: HistoryRow): FinanceHistoryEntry {
  const cash = Number(row.cash_centavos);
  const direction: 'addition' | 'deduction' = cash > 0 ? 'addition' : 'deduction';

  let label: string;
  let source: string;
  let detail: string | null = null;
  let method: PaymentMethod | null = null;
  let reference: string | null = null;
  let note: string | null = null;

  switch (row.entry_type) {
    case 'contribution': {
      label = `${incomeCategoryLabel((row.category ?? 'donation') as IncomeCategory)} receipt ${
        row.contribution_no ?? ''
      }`;
      source = row.payer_name ?? 'General fund';
      method = asMethod(row.contribution_method);
      reference = row.contribution_reference;
      note = row.contribution_note;
      break;
    }
    case 'expense': {
      label = `Expense ${row.expense_no ?? ''}`;
      source = row.payee ?? row.expense_category ?? 'Operating expense';
      detail = row.description;
      method = asMethod(row.expense_method);
      reference = row.expense_reference;
      note = row.expense_note;
      break;
    }
    case 'patronage_distribution': {
      if (row.patron_batch_no) {
        label = `Patronage batch ${row.patron_batch_no}`;
        const count = Number(row.patron_batch_count ?? 0);
        source = `${count} member${count === 1 ? '' : 's'} · ${row.patron_period_start ?? ''} to ${row.patron_period_end ?? ''}`;
        method = asMethod(row.patron_batch_method);
        reference = row.patron_batch_reference;
        note = row.patron_batch_note;
      } else {
        label = `Patronage ${row.distribution_no ?? ''}`;
        source = row.patron_member_name ?? 'Member';
        method = asMethod(row.patron_method);
        reference = row.patron_reference;
        note = row.patron_note;
      }
      break;
    }
    case 'payment': {
      label = `Loan payment ${row.payment_no ?? ''}`;
      source = row.loan_member_name ?? 'Member';
      detail = row.payment_loan_no;
      method = asMethod(row.payment_method);
      reference = row.payment_reference;
      break;
    }
    case 'collectible_payment': {
      label = `Collectible payment ${row.collectible_payment_no ?? ''}`;
      source = row.collectible_member_name ?? 'Member';
      method = asMethod(row.collectible_payment_method);
      reference = row.collectible_payment_reference;
      break;
    }
    case 'loan_disbursement': {
      label = `Loan disbursement ${row.loan_no ?? ''}`;
      source = row.loan_member_name ?? 'Member';
      detail = row.loan_purpose;
      break;
    }
    case 'opening_balance': {
      label = 'Opening balance';
      source = openingNote(row.memo) ?? 'Fund opening';
      break;
    }
    default: {
      label = row.memo ?? row.entry_type;
      source = 'Journal entry';
    }
  }

  return {
    id: row.id,
    entryNo: row.entry_no,
    direction,
    amountCentavos: Math.abs(cash),
    label,
    source,
    detail,
    method,
    reference,
    note,
    occurredOn: asDate(row.occurred_on),
    recordedAt: toIso(row.created_at),
    recordedBy: row.recorded_by,
    entryType: row.entry_type,
  };
}

// GET /api/finance/history — every cash movement in the double-entry journal,
// newest first. Reads-only for any signed-in user; entries with no
// CASH_ON_HAND line (receivables charged, penalties accrued) are excluded
// because they never moved the fund's cash.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  await requireUser(req);

  const limit = parseLimit(req.query.limit, 100, 200);
  const offset = parseOffset(req.query.offset);

  // Fetch one extra row so the client can tell whether more exist.
  const { rows } = await pool.query<HistoryRow>(
    `WITH cash AS (
       SELECT journal_entry_id,
              SUM(debit_centavos - credit_centavos)::bigint AS cash_centavos
         FROM journal_lines
        WHERE account = 'CASH_ON_HAND'
        GROUP BY journal_entry_id
       HAVING SUM(debit_centavos - credit_centavos) <> 0
     )
     SELECT
       je.id, je.entry_no, je.entry_type, je.occurred_on, je.memo, je.created_at,
       u.display_name AS recorded_by,
       cash.cash_centavos,
       fc.contribution_no, fc.category, fc.payer_name, fc.method AS contribution_method,
       fc.reference AS contribution_reference, fc.note AS contribution_note,
       e.expense_no, e.category AS expense_category, e.description, e.payee,
       e.method AS expense_method, e.reference AS expense_reference, e.note AS expense_note,
       p.distribution_no, p.method AS patron_method, p.reference AS patron_reference,
       p.note AS patron_note, pm.full_name AS patron_member_name,
       pb.batch_no AS patron_batch_no, pb.method AS patron_batch_method,
       pb.reference AS patron_batch_reference, pb.note AS patron_batch_note,
       pb.period_start AS patron_period_start, pb.period_end AS patron_period_end,
       pbs.member_count AS patron_batch_count,
       pay.payment_no, pay.method AS payment_method, pay.reference AS payment_reference,
       pl.loan_no AS payment_loan_no,
       l.loan_no, l.purpose AS loan_purpose, lm.member_no AS loan_member_no,
       lm.full_name AS loan_member_name,
       cp.payment_no AS collectible_payment_no, cp.method AS collectible_payment_method,
       cp.reference AS collectible_payment_reference,
       cm.member_no AS collectible_member_no, cm.full_name AS collectible_member_name
      FROM journal_entries je
      JOIN cash ON cash.journal_entry_id = je.id
      JOIN users u ON u.id = je.created_by
      LEFT JOIN fund_contributions fc ON fc.journal_entry_id = je.id
      LEFT JOIN expenses e ON e.journal_entry_id = je.id
      LEFT JOIN LATERAL (
        SELECT p.distribution_no, p.method, p.reference, p.note, p.member_id
          FROM patronage_distributions p
         WHERE p.journal_entry_id = je.id AND p.batch_id IS NULL
         ORDER BY p.created_at ASC
         LIMIT 1
      ) p ON true
      LEFT JOIN LATERAL (
        SELECT p.batch_id, COUNT(*)::int AS member_count
          FROM patronage_distributions p
         WHERE p.journal_entry_id = je.id AND p.batch_id IS NOT NULL
         GROUP BY p.batch_id
         LIMIT 1
      ) pbs ON true
      LEFT JOIN patronage_batches pb ON pb.id = pbs.batch_id
      LEFT JOIN members pm ON pm.id = p.member_id
      LEFT JOIN payments pay ON pay.journal_entry_id = je.id
      LEFT JOIN loans pl ON pl.id = pay.loan_id
      LEFT JOIN loans l ON l.id = je.reference_id AND je.reference_type = 'loan'
      LEFT JOIN members lm ON lm.id = COALESCE(pay.member_id, l.member_id)
      LEFT JOIN collectible_payments cp ON cp.journal_entry_id = je.id
      LEFT JOIN collectibles c ON c.id = cp.collectible_id
      LEFT JOIN members cm ON cm.id = c.member_id
      WHERE je.voided_at IS NULL
      ORDER BY je.occurred_on DESC, je.created_at DESC
      LIMIT $1 OFFSET $2`,
    [limit + 1, offset],
  );

  const hasMore = rows.length > limit;
  const entries = (hasMore ? rows.slice(0, limit) : rows).map(mapEntry);

  json(res, 200, { entries, hasMore, limit });
});