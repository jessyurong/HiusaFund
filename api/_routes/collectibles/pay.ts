import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole } from '../../_lib/auth';
import { withTransaction } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import {
  badRequest,
  conflict,
  isUniqueViolation,
  notFound,
} from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { extractIdempotencyKey, postJournalEntry } from '../../_lib/ledger';
import {
  optionalString,
  requireCentavos,
  requireDate,
  requireOneOf,
} from '../../_lib/validate';
import { manilaToday } from '../../../shared/dates';
import type { CollectiblePayment, CollectibleStatus, PaymentMethod } from '../../../shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_METHODS = ['cash', 'gcash', 'bank'] as const;

interface CollectibleLockRow {
  id: string;
  collectible_no: string;
  member_id: string;
  amount_centavos: number;
  member_no: string;
  member_name: string;
}

interface PaymentRow {
  id: string;
  payment_no: string;
  collectible_id: string;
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

function paymentStatus(amountCentavos: number, paidCentavos: number): CollectibleStatus {
  if (paidCentavos >= amountCentavos) return 'paid';
  return paidCentavos > 0 ? 'partial' : 'open';
}

// POST /api/collectibles/pay — treasurer only. Collects part or all of a
// collectible: Dr CASH_ON_HAND / Cr COLLECTIBLES. Blocks overpayment.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'POST');
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const collectibleId = typeof body.collectibleId === 'string' ? body.collectibleId.trim() : '';
  if (!UUID_RE.test(collectibleId)) throw badRequest('Select a valid collectible.');

  const amountCentavos = requireCentavos(body.amountPesos ?? body.amount, 'Amount');
  const receivedOn = requireDate(body.receivedOn, 'Date received', manilaToday());
  const method = requireOneOf(body.method ?? 'cash', 'Method', VALID_METHODS);
  const reference = optionalString(body.reference, 'Reference', 120);
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let result: {
    payment: CollectiblePayment;
    collectible: {
      id: string;
      collectibleNo: string;
      paidCentavos: number;
      balanceCentavos: number;
      status: CollectibleStatus;
    };
  };

  try {
    result = await withTransaction(async (tx) => {
      if (idempotencyKey) {
        const dup = await tx.query(
          'SELECT 1 FROM collectible_payments WHERE idempotency_key = $1',
          [idempotencyKey],
        );
        if (dup.rowCount) {
          throw conflict('Duplicate submission detected. This payment was already recorded.');
        }
      }

      const lockRes = await tx.query<CollectibleLockRow>(
        `SELECT c.id, c.collectible_no, c.member_id, c.amount_centavos,
                m.member_no, m.full_name AS member_name
           FROM collectibles c
           JOIN members m ON m.id = c.member_id
          WHERE c.id = $1 AND c.voided_at IS NULL
          FOR UPDATE OF c`,
        [collectibleId],
      );
      if (!lockRes.rows.length) throw notFound('Collectible not found.');
      const item = lockRes.rows[0];
      const totalDueCentavos = Number(item.amount_centavos);

      const paidRes = await tx.query<{ paid: number }>(
        `SELECT COALESCE(SUM(amount_centavos), 0)::bigint AS paid
           FROM collectible_payments
          WHERE collectible_id = $1 AND voided_at IS NULL`,
        [collectibleId],
      );
      const paidBeforeCentavos = Number(paidRes.rows[0].paid);
      const balanceBeforeCentavos = Math.max(0, totalDueCentavos - paidBeforeCentavos);

      if (balanceBeforeCentavos <= 0) {
        throw conflict('This collectible is already fully paid.');
      }
      if (amountCentavos > balanceBeforeCentavos) {
        throw badRequest('Payment exceeds the remaining collectible balance.');
      }

      const paymentNo = await nextNo(tx, 'collectible_payment_no_seq', 'CP');
      const journalEntryId = await postJournalEntry(tx, {
        entryType: 'collectible_payment',
        occurredOn: receivedOn,
        memo: `Collectible payment ${paymentNo} for ${item.collectible_no} (${item.member_name})`,
        referenceType: 'collectible_payment',
        createdBy: actor.id,
        lines: [
          { account: 'CASH_ON_HAND', debitCentavos: amountCentavos, creditCentavos: 0 },
          { account: 'COLLECTIBLES', debitCentavos: 0, creditCentavos: amountCentavos },
        ],
      });

      const { rows } = await tx.query<PaymentRow>(
        `INSERT INTO collectible_payments (
           payment_no, collectible_id, amount_centavos, received_on, method, reference,
           journal_entry_id, received_by, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, payment_no, collectible_id, amount_centavos, received_on, method,
                   reference, journal_entry_id, received_by, voided_at, void_reason, created_at,
                   $10::text AS received_by_name`,
        [
          paymentNo,
          collectibleId,
          amountCentavos,
          receivedOn,
          method,
          reference,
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

      const paidCentavos = paidBeforeCentavos + amountCentavos;
      const balanceCentavos = totalDueCentavos - paidCentavos;

      await writeAudit(tx, actor, {
        action: 'collectible.payment',
        entityType: 'collectible',
        entityId: collectibleId,
        after: {
          paymentNo,
          collectibleNo: item.collectible_no,
          memberNo: item.member_no,
          memberName: item.member_name,
          amountCentavos,
          receivedOn,
          method,
          reference,
          paidCentavos,
          balanceCentavos,
        },
        ip: clientIp(req) ?? forwardedIp(req),
      });

      return {
        payment: {
          id: created.id,
          paymentNo: created.payment_no,
          collectibleId: created.collectible_id,
          collectibleNo: item.collectible_no,
          memberNo: item.member_no,
          memberName: item.member_name,
          amountCentavos: Number(created.amount_centavos),
          receivedOn: created.received_on,
          method: created.method,
          reference: created.reference,
          journalEntryId: created.journal_entry_id,
          receivedBy: created.received_by,
          receivedByName: created.received_by_name,
          voidedAt: created.voided_at ? toIso(created.voided_at) : null,
          voidReason: created.void_reason,
          createdAt: toIso(created.created_at),
        },
        collectible: {
          id: collectibleId,
          collectibleNo: item.collectible_no,
          paidCentavos,
          balanceCentavos,
          status: paymentStatus(totalDueCentavos, paidCentavos),
        },
      };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This payment was already recorded.');
    }
    throw err;
  }

  json(res, 201, result);
});
