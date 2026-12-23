import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { pool, withTransaction, type Queryable } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { postJournalEntry } from '../../_lib/ledger';
import { optionalString, requireDate } from '../../_lib/validate';
import { manilaToday } from '../../../shared/dates';
import { pesosToCentavos } from '../../../shared/money';
import type { OpeningBalance } from '../../../shared/domain';

interface OpeningEntryRow {
  id: string;
  entry_no: string;
  occurred_on: string;
  memo: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date | string;
}

interface LineSumRow {
  account: string;
  debit: number;
  credit: number;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

const MEMO_PREFIX = 'Opening balance';

function noteFromMemo(memo: string | null): string | null {
  if (!memo) return null;
  if (memo === MEMO_PREFIX) return null;
  if (memo.startsWith(`${MEMO_PREFIX}: `)) return memo.slice(MEMO_PREFIX.length + 2);
  return memo;
}

function parseNonNegativePesos(value: unknown, field: string): number {
  if (value === undefined || value === null || value === '') return 0;
  try {
    const centavos = pesosToCentavos(typeof value === 'number' ? value : String(value));
    if (!Number.isInteger(centavos) || centavos < 0) throw new Error('negative');
    return centavos;
  } catch {
    throw badRequest(`${field} must be a valid non-negative peso amount (up to 2 decimals).`);
  }
}

async function getOpeningBalance(db: Queryable): Promise<OpeningBalance | null> {
  const { rows } = await db.query<OpeningEntryRow>(
    `SELECT je.id, je.entry_no, je.occurred_on, je.memo, je.created_by,
            u.display_name AS created_by_name, je.created_at
       FROM journal_entries je
       LEFT JOIN users u ON u.id = je.created_by
      WHERE je.entry_type = 'opening_balance' AND je.voided_at IS NULL
      ORDER BY je.created_at DESC
      LIMIT 1`,
  );
  const entry = rows[0];
  if (!entry) return null;

  const linesRes = await db.query<LineSumRow>(
    `SELECT account,
            COALESCE(SUM(debit_centavos), 0)::bigint AS debit,
            COALESCE(SUM(credit_centavos), 0)::bigint AS credit
       FROM journal_lines
      WHERE journal_entry_id = $1
      GROUP BY account`,
    [entry.id],
  );

  let cashCentavos = 0;
  let collectiblesCentavos = 0;
  let totalCentavos = 0;
  for (const line of linesRes.rows) {
    const net = Number(line.debit) - Number(line.credit);
    if (line.account === 'CASH_ON_HAND') cashCentavos = net;
    else if (line.account === 'COLLECTIBLES') collectiblesCentavos = net;
    else if (line.account === 'BEGINNING_CAPITAL') totalCentavos = -net;
  }
  if (totalCentavos === 0) totalCentavos = cashCentavos + collectiblesCentavos;

  return {
    id: entry.id,
    entryNo: entry.entry_no,
    occurredOn: entry.occurred_on,
    cashCentavos,
    collectiblesCentavos,
    totalCentavos,
    note: noteFromMemo(entry.memo),
    createdBy: entry.created_by,
    createdByName: entry.created_by_name,
    createdAt: toIso(entry.created_at),
  };
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');
  if (req.method === 'GET') {
    await requireUser(req);
    const opening = await getOpeningBalance(pool);
    json(res, 200, { opening });
    return;
  }
  await recordOpening(req, res);
});

// POST /api/fund/opening — treasurer only. Records the fund's opening
// balance once: Dr CASH_ON_HAND / Dr COLLECTIBLES / Cr BEGINNING_CAPITAL.
async function recordOpening(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const cashCentavos = parseNonNegativePesos(body.cashPesos ?? body.cash, 'Opening cash');
  const collectiblesCentavos = parseNonNegativePesos(
    body.collectiblesPesos ?? body.collectibles,
    'Opening collectibles',
  );
  const occurredOn = requireDate(body.occurredOn, 'Date', manilaToday());
  const note = optionalString(body.note, 'Note', 300);

  const totalCentavos = cashCentavos + collectiblesCentavos;
  if (totalCentavos <= 0) {
    throw badRequest('Enter an opening cash or collectible amount.');
  }

  const memo = note ? `${MEMO_PREFIX}: ${note}` : MEMO_PREFIX;
  const lines: { account: string; debitCentavos: number; creditCentavos: number }[] = [];
  if (cashCentavos > 0) {
    lines.push({ account: 'CASH_ON_HAND', debitCentavos: cashCentavos, creditCentavos: 0 });
  }
  if (collectiblesCentavos > 0) {
    lines.push({ account: 'COLLECTIBLES', debitCentavos: collectiblesCentavos, creditCentavos: 0 });
  }
  lines.push({ account: 'BEGINNING_CAPITAL', debitCentavos: 0, creditCentavos: totalCentavos });

  let opening: OpeningBalance | null;
  try {
    opening = await withTransaction(async (tx) => {
      const existing = await tx.query(
        `SELECT 1 FROM journal_entries
          WHERE entry_type = 'opening_balance' AND voided_at IS NULL
          LIMIT 1`,
      );
      if (existing.rowCount) {
        throw conflict('Opening balance has already been recorded.');
      }

      const journalEntryId = await postJournalEntry(tx, {
        entryType: 'opening_balance',
        occurredOn,
        memo,
        referenceType: 'opening_balance',
        createdBy: actor.id,
        lines,
      });

      // Link the journal entry back to itself so the opening balance is easy
      // to trace from the ledger (reference_id is otherwise a row id).
      await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
        journalEntryId,
        journalEntryId,
      ]);

      await writeAudit(tx, actor, {
        action: 'fund.opening',
        entityType: 'fund',
        entityId: journalEntryId,
        after: {
          cashCentavos,
          collectiblesCentavos,
          totalCentavos,
          occurredOn,
          note,
        },
        ip: clientIp(req) ?? forwardedIp(req),
      });

      return getOpeningBalance(tx);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'opening_balance')) {
      throw conflict('Opening balance has already been recorded.');
    }
    throw err;
  }

  json(res, 201, { opening });
}
