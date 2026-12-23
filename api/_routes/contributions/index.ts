import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import {
  extractIdempotencyKey,
  getAvailableFundsCentavos,
  postJournalEntry,
} from '../../_lib/ledger';
import {
  optionalString,
  parseLimit,
  requireCentavos,
  requireDate,
  requireOneOf,
} from '../../_lib/validate';
import { manilaToday } from '../../../shared/dates';
import {
  INCOME_CATEGORY_VALUES,
  incomeCategoryAccount,
  incomeCategoryLabel,
  type IncomeCategory,
} from '../../../shared/accounts';
import type { Contribution, PaymentMethod } from '../../../shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_METHODS = ['cash', 'gcash', 'bank'] as const;
// Categories that can be received from the general fund / non-members.
const GENERAL_CATEGORIES: readonly IncomeCategory[] = [
  'donation',
  'baka_head',
  'baboy_head',
  'dishwashing',
];

interface ContributionRow {
  id: string;
  contribution_no: string;
  member_id: string | null;
  member_no: string | null;
  member_name: string | null;
  category: IncomeCategory;
  payer_name: string | null;
  note: string | null;
  amount_centavos: number;
  received_on: string;
  method: PaymentMethod;
  reference: string | null;
  journal_entry_id: string;
  received_by: string;
  received_by_name: string;
  voided_at: Date | string | null;
  void_reason: string | null;
  created_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapContribution(row: ContributionRow): Contribution {
  return {
    id: row.id,
    contributionNo: row.contribution_no,
    memberId: row.member_id,
    memberNo: row.member_no,
    memberName: row.member_name,
    category: row.category,
    payerName: row.payer_name,
    note: row.note,
    amountCentavos: Number(row.amount_centavos),
    receivedOn: row.received_on,
    method: row.method,
    reference: row.reference,
    journalEntryId: row.journal_entry_id,
    receivedBy: row.received_by,
    receivedByName: row.received_by_name,
    voidedAt: row.voided_at ? toIso(row.voided_at) : null,
    voidReason: row.void_reason,
    createdAt: toIso(row.created_at),
  };
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await listContributions(req, res);
  } else {
    await createContribution(req, res);
  }
});

// GET /api/contributions — both roles can read
async function listContributions(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);
  const limit = parseLimit(req.query.limit, 50, 200);
  const { rows } = await pool.query<ContributionRow>(
    `SELECT c.id, c.contribution_no, c.member_id, m.member_no, m.full_name AS member_name,
            c.category, c.payer_name, c.note, c.amount_centavos, c.received_on, c.method,
            c.reference, c.journal_entry_id, c.received_by, u.display_name AS received_by_name,
            c.voided_at, c.void_reason, c.created_at
       FROM fund_contributions c
       LEFT JOIN members m ON m.id = c.member_id
       JOIN users u ON u.id = c.received_by
      ORDER BY c.received_on DESC, c.created_at DESC
      LIMIT $1`,
    [limit],
  );
  const availableFundsCentavos = await getAvailableFundsCentavos(pool);
  json(res, 200, {
    contributions: rows.map(mapContribution),
    availableFundsCentavos,
  });
}

// POST /api/contributions — treasurer only. Records an income receipt
// (categorised) and posts Dr CASH_ON_HAND / Cr <income account>.
async function createContribution(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const category = requireOneOf(
    body.category ?? 'monthly_dues',
    'Category',
    INCOME_CATEGORY_VALUES,
  );

  const rawMemberId = typeof body.memberId === 'string' ? body.memberId.trim() : '';
  if (rawMemberId && !UUID_RE.test(rawMemberId)) throw badRequest('Select a valid member.');
  const memberId = rawMemberId || null;

  const payerName = optionalString(body.payerName, 'Paid by', 160);
  const note = optionalString(body.note, 'Note', 300);

  if (!memberId && !payerName && !GENERAL_CATEGORIES.includes(category)) {
    throw badRequest('Select a member or enter who paid.');
  }

  const amountCentavos = requireCentavos(body.amountPesos ?? body.amount, 'Amount');
  const receivedOn = requireDate(body.receivedOn, 'Date received', manilaToday());
  const method = requireOneOf(body.method ?? 'cash', 'Method', VALID_METHODS);
  const reference = optionalString(body.reference, 'Reference', 120);
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let result: { contribution: Contribution; availableFundsCentavos: number };
  try {
    result = await withTransaction(async (tx) => {
      if (idempotencyKey) {
        const dup = await tx.query(
          'SELECT 1 FROM fund_contributions WHERE idempotency_key = $1',
          [idempotencyKey],
        );
        if (dup.rowCount) {
          throw conflict('Duplicate submission detected. This contribution was already recorded.');
        }
      }

      let member: { id: string; member_no: string; full_name: string } | null = null;
      if (memberId) {
        const memberRes = await tx.query<{ id: string; member_no: string; full_name: string }>(
          'SELECT id, member_no, full_name FROM members WHERE id = $1',
          [memberId],
        );
        if (!memberRes.rows.length) throw notFound('Member not found.');
        member = memberRes.rows[0];
      }

      const categoryLabel = incomeCategoryLabel(category);
      const incomeAccount = incomeCategoryAccount(category);
      const contributionNo = await nextNo(tx, 'contribution_no_seq', 'CON');
      const sourceName = member?.full_name ?? payerName ?? 'general fund';

      const journalEntryId = await postJournalEntry(tx, {
        entryType: 'contribution',
        occurredOn: receivedOn,
        memo: `${categoryLabel} receipt ${contributionNo} from ${sourceName}`,
        referenceType: 'contribution',
        createdBy: actor.id,
        lines: [
          { account: 'CASH_ON_HAND', debitCentavos: amountCentavos, creditCentavos: 0 },
          { account: incomeAccount, debitCentavos: 0, creditCentavos: amountCentavos },
        ],
      });

      const { rows } = await tx.query<ContributionRow>(
        `INSERT INTO fund_contributions (
           contribution_no, member_id, category, payer_name, note, amount_centavos, received_on,
           method, reference, journal_entry_id, received_by, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, contribution_no, member_id, category, payer_name, note, amount_centavos,
                   received_on, method, reference, journal_entry_id, received_by, voided_at,
                   void_reason, created_at,
                   $13::text AS member_no, $14::text AS member_name, $15::text AS received_by_name`,
        [
          contributionNo,
          memberId,
          category,
          payerName,
          note,
          amountCentavos,
          receivedOn,
          method,
          reference,
          journalEntryId,
          actor.id,
          idempotencyKey,
          member?.member_no ?? null,
          member?.full_name ?? null,
          actor.displayName,
        ],
      );
      const created = rows[0];

      await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
        created.id,
        journalEntryId,
      ]);

      await writeAudit(tx, actor, {
        action: 'contribution.create',
        entityType: 'contribution',
        entityId: created.id,
        after: {
          contributionNo,
          category,
          memberNo: member?.member_no ?? null,
          memberName: member?.full_name ?? null,
          payerName,
          amountCentavos,
          receivedOn,
          method,
          reference,
          note,
        },
        ip: clientIp(req) ?? forwardedIp(req),
      });

      const availableFundsCentavos = await getAvailableFundsCentavos(tx);
      return { contribution: mapContribution(created), availableFundsCentavos };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This contribution was already recorded.');
    }
    throw err;
  }

  json(res, 201, result);
}
