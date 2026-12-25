import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { pool, withTransaction } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { extractIdempotencyKey, postJournalEntry } from '../../_lib/ledger';
import {
  optionalString,
  parseLimit,
  requireCentavos,
  requireDate,
  requireOneOf,
} from '../../_lib/validate';
import { manilaToday } from '../../_shared/dates';
import type {
  PatronageBatch,
  PatronageBasis,
  PatronageDistribution,
  PaymentMethod,
} from '../../_shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_METHODS = ['cash', 'gcash', 'bank'] as const;

interface PatronageRow {
  id: string;
  distribution_no: string;
  member_id: string;
  member_no: string;
  member_name: string;
  loan_id: string | null;
  loan_no: string | null;
  source: PatronageDistribution['source'];
  amount_centavos: number;
  distributed_on: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  patronage_rate_pct: number | null;
  interest_base_centavos: number | null;
  on_time: boolean | null;
  batch_id: string | null;
  batch_no: string | null;
  batch_period_start: string | null;
  batch_period_end: string | null;
  basis_centavos: number | null;
  journal_entry_id: string;
  distributed_by: string;
  distributed_by_name: string;
  voided_at: Date | string | null;
  void_reason: string | null;
  created_at: Date | string;
}

interface PatronageBatchRow {
  id: string;
  batch_no: string;
  period_start: string;
  period_end: string;
  pool_centavos: number;
  basis: PatronageBasis;
  total_basis_centavos: number;
  distributed_on: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  journal_entry_id: string;
  created_by: string;
  created_by_name: string;
  distribution_count: number;
  created_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapBatch(row: PatronageBatchRow): PatronageBatch {
  return {
    id: row.id,
    batchNo: row.batch_no,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    poolCentavos: Number(row.pool_centavos),
    basis: row.basis,
    totalBasisCentavos: Number(row.total_basis_centavos),
    distributedOn: row.distributed_on,
    method: row.method,
    reference: row.reference,
    note: row.note,
    journalEntryId: row.journal_entry_id,
    distributionCount: Number(row.distribution_count),
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
  };
}

function mapDistribution(row: PatronageRow): PatronageDistribution {
  return {
    id: row.id,
    distributionNo: row.distribution_no,
    memberId: row.member_id,
    memberNo: row.member_no,
    memberName: row.member_name,
    loanId: row.loan_id,
    loanNo: row.loan_no,
    source: row.source,
    amountCentavos: Number(row.amount_centavos),
    distributedOn: row.distributed_on,
    method: row.method,
    reference: row.reference,
    note: row.note,
    patronageRatePct:
      row.patronage_rate_pct === null || row.patronage_rate_pct === undefined
        ? null
        : Number(row.patronage_rate_pct),
    interestBaseCentavos:
      row.interest_base_centavos === null || row.interest_base_centavos === undefined
        ? null
        : Number(row.interest_base_centavos),
    onTime: row.on_time,
    batchId: row.batch_id,
    batchNo: row.batch_no,
    batchPeriodStart: row.batch_period_start,
    batchPeriodEnd: row.batch_period_end,
    basisCentavos:
      row.basis_centavos === null || row.basis_centavos === undefined
        ? null
        : Number(row.basis_centavos),
    journalEntryId: row.journal_entry_id,
    distributedBy: row.distributed_by,
    distributedByName: row.distributed_by_name,
    voidedAt: row.voided_at ? toIso(row.voided_at) : null,
    voidReason: row.void_reason,
    createdAt: toIso(row.created_at),
  };
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');
  if (req.method === 'GET') {
    await listPatronage(req, res);
  } else {
    await createPatronage(req, res);
  }
});

// GET /api/patronage — both roles can read.
async function listPatronage(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);
  const limit = parseLimit(req.query.limit, 100, 200);
  const [distRes, batchRes] = await Promise.all([
    pool.query<PatronageRow>(
      `SELECT p.id, p.distribution_no, p.member_id, m.member_no, m.full_name AS member_name,
              p.loan_id, l.loan_no, p.source,
              p.amount_centavos, p.distributed_on, p.method, p.reference, p.note,
              p.patronage_rate_pct, p.interest_base_centavos, p.on_time,
              p.batch_id, b.batch_no,
              b.period_start AS batch_period_start, b.period_end AS batch_period_end,
              p.basis_centavos,
              p.journal_entry_id, p.distributed_by, u.display_name AS distributed_by_name,
              p.voided_at, p.void_reason, p.created_at
         FROM patronage_distributions p
         JOIN members m ON m.id = p.member_id
         LEFT JOIN loans l ON l.id = p.loan_id
         LEFT JOIN patronage_batches b ON b.id = p.batch_id
         JOIN users u ON u.id = p.distributed_by
        ORDER BY p.distributed_on DESC, p.created_at DESC, p.distribution_no DESC
        LIMIT $1`,
      [limit],
    ),
    pool.query<PatronageBatchRow>(
      `SELECT b.id, b.batch_no, b.period_start, b.period_end, b.pool_centavos, b.basis,
              b.total_basis_centavos, b.distributed_on, b.method, b.reference, b.note,
              b.journal_entry_id, b.created_by, u.display_name AS created_by_name,
              COUNT(p.id)::int AS distribution_count, b.created_at
         FROM patronage_batches b
         JOIN users u ON u.id = b.created_by
         LEFT JOIN patronage_distributions p ON p.batch_id = b.id
        GROUP BY b.id, u.display_name
        ORDER BY b.distributed_on DESC, b.created_at DESC
        LIMIT $1`,
      [limit],
    ),
  ]);
  json(res, 200, {
    distributions: distRes.rows.map(mapDistribution),
    batches: batchRes.rows.map(mapBatch),
  });
}

// POST /api/patronage — treasurer only. Dr PATRONAGE_DISTRIBUTED / Cr CASH_ON_HAND.
async function createPatronage(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const memberId = typeof body.memberId === 'string' ? body.memberId.trim() : '';
  if (!UUID_RE.test(memberId)) throw badRequest('Select a valid member.');

  const amountCentavos = requireCentavos(body.amountPesos ?? body.amount, 'Amount');
  const distributedOn = requireDate(body.distributedOn, 'Date distributed', manilaToday());
  const method = requireOneOf(body.method ?? 'cash', 'Method', VALID_METHODS);
  const reference = optionalString(body.reference, 'Reference', 120);
  const note = optionalString(body.note, 'Note', 300);
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let distribution: PatronageDistribution;
  try {
    distribution = await withTransaction(async (tx) => {
      if (idempotencyKey) {
        const dup = await tx.query(
          'SELECT 1 FROM patronage_distributions WHERE idempotency_key = $1',
          [idempotencyKey],
        );
        if (dup.rowCount) {
          throw conflict('Duplicate submission detected. This patronage was already recorded.');
        }
      }

      const memberRes = await tx.query<{ id: string; member_no: string; full_name: string }>(
        'SELECT id, member_no, full_name FROM members WHERE id = $1',
        [memberId],
      );
      if (!memberRes.rows.length) throw notFound('Member not found.');
      const member = memberRes.rows[0];

      const distributionNo = await nextNo(tx, 'patronage_no_seq', 'PAT');
      const journalEntryId = await postJournalEntry(tx, {
        entryType: 'patronage_distribution',
        occurredOn: distributedOn,
        memo: `Patronage ${distributionNo} to ${member.full_name}`,
        referenceType: 'patronage',
        createdBy: actor.id,
        lines: [
          { account: 'PATRONAGE_DISTRIBUTED', debitCentavos: amountCentavos, creditCentavos: 0 },
          { account: 'CASH_ON_HAND', debitCentavos: 0, creditCentavos: amountCentavos },
        ],
      });

      const { rows } = await tx.query<PatronageRow>(
        `INSERT INTO patronage_distributions (
           distribution_no, member_id, amount_centavos, distributed_on, method, reference,
           note, journal_entry_id, distributed_by, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, distribution_no, member_id, amount_centavos, distributed_on, method,
                   reference, note, journal_entry_id, distributed_by, voided_at, void_reason,
                   created_at, $11::text AS member_no, $12::text AS member_name,
                   $13::text AS distributed_by_name,
                   NULL::uuid AS loan_id, NULL::text AS loan_no, 'manual'::text AS source,
                   NULL::numeric AS patronage_rate_pct,
                   NULL::bigint AS interest_base_centavos, NULL::boolean AS on_time,
                   NULL::uuid AS batch_id, NULL::text AS batch_no,
                   NULL::date AS batch_period_start, NULL::date AS batch_period_end,
                   NULL::bigint AS basis_centavos`,
        [
          distributionNo,
          memberId,
          amountCentavos,
          distributedOn,
          method,
          reference,
          note,
          journalEntryId,
          actor.id,
          idempotencyKey,
          member.member_no,
          member.full_name,
          actor.displayName,
        ],
      );
      const created = rows[0];

      await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
        created.id,
        journalEntryId,
      ]);

      await writeAudit(tx, actor, {
        action: 'patronage.create',
        entityType: 'patronage',
        entityId: created.id,
        after: {
          distributionNo,
          memberNo: member.member_no,
          memberName: member.full_name,
          amountCentavos,
          distributedOn,
          method,
          reference,
          note,
        },
        ip: clientIp(req) ?? forwardedIp(req),
      });

      return mapDistribution(created);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This patronage was already recorded.');
    }
    throw err;
  }

  json(res, 201, { distribution });
}
