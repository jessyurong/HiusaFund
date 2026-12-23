import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { pool } from '../../_lib/db';
import { notFound } from '../../_lib/errors';
import { handler, json, requireMethod } from '../../_lib/http';
import type { PaymentMethod, PaymentReceipt } from '../../../shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ReceiptRow {
  id: string;
  payment_no: string;
  loan_id: string;
  loan_no: string;
  member_id: string;
  member_no: string;
  member_name: string;
  amount_centavos: number;
  received_on: string;
  method: PaymentMethod;
  reference: string | null;
  allocation: { principal: number; interest: number; penalty: number };
  journal_entry_id: string;
  received_by: string;
  received_by_name: string;
  voided_at: Date | string | null;
  void_reason: string | null;
  created_at: Date | string;
  loan_principal_centavos: number;
  loan_interest_centavos: number;
  loan_total_paid_after: number;
  loan_remaining_after: number;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

// GET /api/payments/:id — single payment receipt with balances as of that payment.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  await requireUser(req);

  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!UUID_RE.test(id)) throw notFound('Receipt not found.');

  const { rows } = await pool.query<ReceiptRow>(
    `SELECT p.*, l.loan_no, l.principal_centavos AS loan_principal_centavos,
            l.interest_centavos AS loan_interest_centavos,
            m.member_no, m.full_name AS member_name,
            u.display_name AS received_by_name,
            COALESCE((
              SELECT SUM(p2.amount_centavos)
                FROM payments p2
               WHERE p2.loan_id = p.loan_id
                 AND p2.voided_at IS NULL
                 AND (
                   p2.created_at < p.created_at
                   OR (
                     p2.created_at = p.created_at
                     AND substring(p2.payment_no from 5)::int <= substring(p.payment_no from 5)::int
                   )
                 )
            ), 0)::bigint AS loan_total_paid_after,
            GREATEST(0,
              (l.principal_centavos + l.interest_centavos + COALESCE((
                SELECT SUM(ls.penalty_centavos)
                  FROM loan_schedule ls
                 WHERE ls.loan_id = l.id
              ), 0)) -
              COALESCE((
                SELECT SUM(p2.amount_centavos)
                  FROM payments p2
                 WHERE p2.loan_id = p.loan_id
                   AND p2.voided_at IS NULL
                   AND (
                     p2.created_at < p.created_at
                     OR (
                       p2.created_at = p.created_at
                       AND substring(p2.payment_no from 5)::int <= substring(p.payment_no from 5)::int
                     )
                   )
              ), 0)
            )::bigint AS loan_remaining_after
       FROM payments p
       JOIN loans l ON l.id = p.loan_id
       JOIN members m ON m.id = p.member_id
       JOIN users u ON u.id = p.received_by
      WHERE p.id = $1`,
    [id],
  );
  if (!rows.length) throw notFound('Receipt not found.');
  const r = rows[0];

  const receipt: PaymentReceipt = {
    id: r.id,
    paymentNo: r.payment_no,
    loanId: r.loan_id,
    loanNo: r.loan_no,
    memberId: r.member_id,
    memberNo: r.member_no,
    memberName: r.member_name,
    amountCentavos: Number(r.amount_centavos),
    receivedOn: r.received_on,
    method: r.method,
    reference: r.reference,
    allocation: r.allocation,
    journalEntryId: r.journal_entry_id,
    receivedBy: r.received_by,
    receivedByName: r.received_by_name,
    voidedAt: r.voided_at ? toIso(r.voided_at) : null,
    voidReason: r.void_reason,
    createdAt: toIso(r.created_at),
    loanPrincipalCentavos: Number(r.loan_principal_centavos),
    loanInterestCentavos: Number(r.loan_interest_centavos),
    loanTotalPaidAfterCentavos: Number(r.loan_total_paid_after),
    loanRemainingBalanceAfterCentavos: Number(r.loan_remaining_after),
    loanStatus: Number(r.loan_remaining_after) === 0 ? 'fully_paid' : 'active',
  };

  json(res, 200, { receipt });
});
