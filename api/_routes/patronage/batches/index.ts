import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole } from '../../../_lib/auth';
import { withTransaction } from '../../../_lib/db';
import { nextNo } from '../../../_lib/codes';
import { writeAudit } from '../../../_lib/audit';
import { badRequest, conflict, isUniqueViolation } from '../../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../../_lib/http';
import {
  extractIdempotencyKey,
  getAvailableFundsCentavos,
  postJournalEntry,
} from '../../../_lib/ledger';
import {
  findOverlappingBatch,
  loadPatronageBasis,
} from '../../../_lib/patronage';
import {
  optionalString,
  requireCentavos,
  requireDate,
  requireOneOf,
} from '../../../_lib/validate';
import { manilaToday } from '../../../_shared/dates';
import { formatCentavos } from '../../../_shared/money';
import { allocatePatronage } from '../../../_shared/patronage';
import type { PatronageBatch, PaymentMethod } from '../../../_shared/domain';

const VALID_METHODS = ['cash', 'gcash', 'bank'] as const;

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

// POST /api/patronage/batches — treasurer only. Transactionally recomputes
// the worksheet, blocks a pool larger than available cash, posts one balanced
// journal entry (Dr Patronage Distributed / Cr Cash on Hand), and records one
// distribution per member in the batch.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'POST');
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const periodStart = requireDate(body.periodStart, 'Period start');
  const periodEnd = requireDate(body.periodEnd, 'Period end');
  if (periodStart > periodEnd) throw badRequest('Period start cannot be after the period end.');
  if (periodEnd > manilaToday()) throw badRequest('Period end cannot be in the future.');

  requireOneOf(body.basis ?? 'interest_paid', 'Basis', ['interest_paid'] as const);
  const poolCentavos = requireCentavos(body.poolPesos ?? body.pool, 'Pool');
  const distributedOn = requireDate(body.distributedOn, 'Distribution date', manilaToday());
  if (distributedOn < periodEnd) {
    throw badRequest('Distribution date cannot be before the period end.');
  }
  const method = requireOneOf(body.method ?? 'cash', 'Method', VALID_METHODS) as PaymentMethod;
  const reference = optionalString(body.reference, 'Reference', 120);
  const note = optionalString(body.note, 'Note', 300);
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let batch: PatronageBatch;
  try {
    batch = await withTransaction(async (tx) => {
      // Serialize batch creation so overlap checks and available-cash checks
      // stay race-safe.
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('patronage_batches'))");

      if (idempotencyKey) {
        const dup = await tx.query(
          'SELECT 1 FROM patronage_batches WHERE idempotency_key = $1',
          [idempotencyKey],
        );
        if (dup.rowCount) {
          throw conflict('Duplicate submission detected. This patronage batch was already recorded.');
        }
      }

      const overlapping = await findOverlappingBatch(tx, periodStart, periodEnd);
      if (overlapping) {
        throw conflict(
          `A patronage batch already covers an overlapping period (${overlapping}).`,
        );
      }

      const basis = await loadPatronageBasis(tx, periodStart, periodEnd);
      if (basis.length === 0) {
        throw badRequest(
          'No interest payments were recorded in this period, so there is no patronage basis to distribute.',
        );
      }

      const availableCashCentavos = await getAvailableFundsCentavos(tx);
      if (poolCentavos > availableCashCentavos) {
        throw badRequest(
          `Pool of ${formatCentavos(poolCentavos)} exceeds available cash on hand (${formatCentavos(availableCashCentavos)}).`,
        );
      }

      const allocations = allocatePatronage(
        poolCentavos,
        basis.map((row) => ({
          memberId: row.memberId,
          memberNo: row.memberNo,
          weightCentavos: row.basisCentavos,
        })),
      );
      const allocatedTotal = allocations.reduce((sum, row) => sum + row.amountCentavos, 0);
      if (allocatedTotal !== poolCentavos) {
        throw new Error('Patronage allocation did not sum to the pool.');
      }

      const totalBasisCentavos = basis.reduce((sum, row) => sum + row.basisCentavos, 0);
      const batchNo = await nextNo(tx, 'patronage_batch_no_seq', 'PAB');

      const journalEntryId = await postJournalEntry(tx, {
        entryType: 'patronage_distribution',
        occurredOn: distributedOn,
        memo: `Patronage batch ${batchNo} (${periodStart} to ${periodEnd})`,
        referenceType: 'patronage_batch',
        createdBy: actor.id,
        lines: [
          { account: 'PATRONAGE_DISTRIBUTED', debitCentavos: poolCentavos, creditCentavos: 0 },
          { account: 'CASH_ON_HAND', debitCentavos: 0, creditCentavos: poolCentavos },
        ],
      });

      const { rows } = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO patronage_batches (
           batch_no, period_start, period_end, pool_centavos, basis, total_basis_centavos,
           distributed_on, method, reference, note, journal_entry_id, created_by, idempotency_key
         )
         VALUES ($1, $2, $3, $4, 'interest_paid', $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, created_at`,
        [
          batchNo,
          periodStart,
          periodEnd,
          poolCentavos,
          totalBasisCentavos,
          distributedOn,
          method,
          reference,
          note,
          journalEntryId,
          actor.id,
          idempotencyKey,
        ],
      );
      const createdBatch = rows[0];

      await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
        createdBatch.id,
        journalEntryId,
      ]);

      for (const allocation of allocations) {
        const distributionNo = await nextNo(tx, 'patronage_no_seq', 'PAT');
        await tx.query(
          `INSERT INTO patronage_distributions (
             distribution_no, member_id, amount_centavos, distributed_on, method, reference,
             note, journal_entry_id, distributed_by, source, batch_id, basis_centavos
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'batch', $10, $11)`,
          [
            distributionNo,
            allocation.memberId,
            allocation.amountCentavos,
            distributedOn,
            method,
            reference,
            note,
            journalEntryId,
            actor.id,
            createdBatch.id,
            allocation.basisCentavos,
          ],
        );
      }

      await writeAudit(tx, actor, {
        action: 'patronage.batch.create',
        entityType: 'patronage_batch',
        entityId: createdBatch.id,
        after: {
          batchNo,
          periodStart,
          periodEnd,
          basis: 'interest_paid',
          poolCentavos,
          totalBasisCentavos,
          memberCount: allocations.length,
          distributedOn,
          method,
          reference,
          note,
          journalEntryId,
        },
        ip: clientIp(req) ?? forwardedIp(req),
      });

      return {
        id: createdBatch.id,
        batchNo,
        periodStart,
        periodEnd,
        poolCentavos,
        basis: 'interest_paid' as const,
        totalBasisCentavos,
        distributedOn,
        method,
        reference,
        note,
        journalEntryId,
        distributionCount: allocations.length,
        createdBy: actor.id,
        createdByName: actor.displayName,
        createdAt: toIso(createdBatch.created_at),
      };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This patronage batch was already recorded.');
    }
    throw err;
  }

  json(res, 201, { batch });
});
