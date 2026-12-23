import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { pool, withTransaction } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { conflict, isUniqueViolation } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { extractIdempotencyKey, postJournalEntry } from '../../_lib/ledger';
import {
  optionalString,
  parseLimit,
  requireCentavos,
  requireDate,
  requireOneOf,
  requireString,
} from '../../_lib/validate';
import { manilaToday } from '../../../shared/dates';
import type { Expense, PaymentMethod } from '../../../shared/domain';

const VALID_METHODS = ['cash', 'gcash', 'bank'] as const;

interface ExpenseRow {
  id: string;
  expense_no: string;
  category: string;
  description: string;
  amount_centavos: number;
  paid_on: string;
  method: PaymentMethod;
  payee: string | null;
  reference: string | null;
  note: string | null;
  journal_entry_id: string;
  recorded_by: string;
  recorded_by_name: string;
  voided_at: Date | string | null;
  void_reason: string | null;
  created_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapExpense(row: ExpenseRow): Expense {
  return {
    id: row.id,
    expenseNo: row.expense_no,
    category: row.category,
    description: row.description,
    amountCentavos: Number(row.amount_centavos),
    paidOn: row.paid_on,
    method: row.method,
    payee: row.payee,
    reference: row.reference,
    note: row.note,
    journalEntryId: row.journal_entry_id,
    recordedBy: row.recorded_by,
    recordedByName: row.recorded_by_name,
    voidedAt: row.voided_at ? toIso(row.voided_at) : null,
    voidReason: row.void_reason,
    createdAt: toIso(row.created_at),
  };
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');
  if (req.method === 'GET') {
    await listExpenses(req, res);
  } else {
    await createExpense(req, res);
  }
});

// GET /api/expenses — both roles can read. Operating expenses (patronage is separate).
async function listExpenses(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);
  const limit = parseLimit(req.query.limit, 100, 200);
  const { rows } = await pool.query<ExpenseRow>(
    `SELECT e.id, e.expense_no, e.category, e.description, e.amount_centavos, e.paid_on,
            e.method, e.payee, e.reference, e.note, e.journal_entry_id, e.recorded_by,
            u.display_name AS recorded_by_name, e.voided_at, e.void_reason, e.created_at
       FROM expenses e
       JOIN users u ON u.id = e.recorded_by
      ORDER BY e.paid_on DESC, e.created_at DESC
      LIMIT $1`,
    [limit],
  );
  json(res, 200, { expenses: rows.map(mapExpense) });
}

// POST /api/expenses — treasurer only. Dr EXPENSES / Cr CASH_ON_HAND.
async function createExpense(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const category = requireString(body.category, 'Category', 80);
  const description = requireString(body.description, 'Description', 300);
  const amountCentavos = requireCentavos(body.amountPesos ?? body.amount, 'Amount');
  const paidOn = requireDate(body.paidOn, 'Date paid', manilaToday());
  const method = requireOneOf(body.method ?? 'cash', 'Method', VALID_METHODS);
  const payee = optionalString(body.payee, 'Payee', 120);
  const reference = optionalString(body.reference, 'Reference', 120);
  const note = optionalString(body.note, 'Note', 500);
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let expense: Expense;
  try {
    expense = await withTransaction(async (tx) => {
      if (idempotencyKey) {
        const dup = await tx.query('SELECT 1 FROM expenses WHERE idempotency_key = $1', [
          idempotencyKey,
        ]);
        if (dup.rowCount) {
          throw conflict('Duplicate submission detected. This expense was already recorded.');
        }
      }

      const expenseNo = await nextNo(tx, 'expense_no_seq', 'EXP');
      const journalEntryId = await postJournalEntry(tx, {
        entryType: 'expense',
        occurredOn: paidOn,
        memo: `Expense ${expenseNo}: ${category} - ${description}`,
        referenceType: 'expense',
        createdBy: actor.id,
        lines: [
          { account: 'EXPENSES', debitCentavos: amountCentavos, creditCentavos: 0 },
          { account: 'CASH_ON_HAND', debitCentavos: 0, creditCentavos: amountCentavos },
        ],
      });

      const { rows } = await tx.query<ExpenseRow>(
        `INSERT INTO expenses (
           expense_no, category, description, amount_centavos, paid_on, method, payee,
           reference, note, journal_entry_id, recorded_by, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, expense_no, category, description, amount_centavos, paid_on, method,
                   payee, reference, note, journal_entry_id, recorded_by, voided_at,
                   void_reason, created_at, $13::text AS recorded_by_name`,
        [
          expenseNo,
          category,
          description,
          amountCentavos,
          paidOn,
          method,
          payee,
          reference,
          note,
          journalEntryId,
          actor.id,
          idempotencyKey,
          actor.displayName,
        ],
      );
      const created = rows[0];

      await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
        created.id,
        journalEntryId,
      ]);

      await writeAudit(tx, actor, {
        action: 'expense.create',
        entityType: 'expense',
        entityId: created.id,
        after: {
          expenseNo,
          category,
          description,
          amountCentavos,
          paidOn,
          method,
          payee,
          reference,
          note,
        },
        ip: clientIp(req) ?? forwardedIp(req),
      });

      return mapExpense(created);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This expense was already recorded.');
    }
    throw err;
  }

  json(res, 201, { expense });
}
