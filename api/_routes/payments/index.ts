import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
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
import {
  allocatePayment,
  assessSchedulePenalties,
  computePatronageCentavos,
  isPatronageOnTime,
  patronageRatePct,
} from '../../_shared/finance';
import { formatCentavos } from '../../_shared/money';
import type { Loan, Payment, PaymentMethod, PaymentReceipt } from '../../_shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_METHODS = ['cash', 'gcash', 'bank'] as const;

interface PaymentListRow {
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
}

interface LoanLockRow {
  id: string;
  loan_no: string;
  member_id: string;
  member_no: string;
  member_name: string;
  principal_centavos: number;
  interest_centavos: number;
  outstanding_principal_centavos: number;
  outstanding_interest_centavos: number;
  outstanding_penalty_centavos: number;
  total_paid_centavos: number;
  penalty_rate_pct: number;
  grace_days: number;
  status: Loan['status'];
  maturity_on: string | null;
}

interface ScheduleLockRow {
  id: string;
  installment_no: number;
  due_on: string;
  principal_centavos: number;
  interest_centavos: number;
  penalty_centavos: number;
  paid_principal_centavos: number;
  paid_interest_centavos: number;
  paid_penalty_centavos: number;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await listPayments(req, res);
  } else {
    await createPayment(req, res);
  }
});

// GET /api/payments?loanId=&memberId=&limit=
async function listPayments(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);

  const limit = parseLimit(req.query.limit, 100, 200);
  const params: unknown[] = [];
  const where: string[] = [];

  const loanId = typeof req.query.loanId === 'string' ? req.query.loanId.trim() : '';
  if (loanId) {
    if (!UUID_RE.test(loanId)) {
      json(res, 200, { payments: [] });
      return;
    }
    params.push(loanId);
    where.push(`p.loan_id = $${params.length}`);
  }

  const memberId = typeof req.query.memberId === 'string' ? req.query.memberId.trim() : '';
  if (memberId) {
    if (!UUID_RE.test(memberId)) {
      json(res, 200, { payments: [] });
      return;
    }
    params.push(memberId);
    where.push(`p.member_id = $${params.length}`);
  }

  params.push(limit);
  const { rows } = await pool.query<PaymentListRow>(
    `SELECT p.*, l.loan_no, m.member_no, m.full_name AS member_name,
            u.display_name AS received_by_name
       FROM payments p
       JOIN loans l ON l.id = p.loan_id
       JOIN members m ON m.id = p.member_id
       JOIN users u ON u.id = p.received_by
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY p.received_on DESC, p.created_at DESC
      LIMIT $${params.length}`,
    params,
  );

  const payments: Payment[] = rows.map((p) => ({
    id: p.id,
    paymentNo: p.payment_no,
    loanId: p.loan_id,
    loanNo: p.loan_no,
    memberId: p.member_id,
    memberNo: p.member_no,
    memberName: p.member_name,
    amountCentavos: Number(p.amount_centavos),
    receivedOn: p.received_on,
    method: p.method,
    reference: p.reference,
    allocation: p.allocation,
    journalEntryId: p.journal_entry_id,
    receivedBy: p.received_by,
    receivedByName: p.received_by_name,
    voidedAt: p.voided_at ? toIso(p.voided_at) : null,
    voidReason: p.void_reason,
    createdAt: toIso(p.created_at),
  }));

  json(res, 200, { payments });
}

// POST /api/payments — treasurer only. Partial allowed, blocks overpayment & duplicates.
async function createPayment(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const loanId = typeof body.loanId === 'string' ? body.loanId.trim() : '';
  if (!UUID_RE.test(loanId)) throw badRequest('Select a valid loan.');

  const amountCentavos = requireCentavos(body.amountPesos ?? body.amount, 'Payment amount');
  const receivedOn = requireDate(body.receivedOn, 'Date received', manilaToday());
  const method = requireOneOf(body.method ?? 'cash', 'Method', VALID_METHODS);
  const reference = optionalString(body.reference, 'Reference', 120);
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let result: { payment: PaymentReceipt; receipt: PaymentReceipt };
  try {
    result = await withTransaction(async (tx) => {
      const loanRes = await tx.query<LoanLockRow>(
        `SELECT l.id, l.loan_no, l.member_id, m.member_no, m.full_name AS member_name,
                l.principal_centavos, l.interest_centavos,
                l.outstanding_principal_centavos, l.outstanding_interest_centavos,
                l.outstanding_penalty_centavos, l.total_paid_centavos, l.status,
                l.maturity_on, s.penalty_rate_pct, s.grace_days
           FROM loans l
           JOIN members m ON m.id = l.member_id
           JOIN settings s ON s.id = l.settings_id
          WHERE l.id = $1
            FOR UPDATE OF l`,
        [loanId],
      );
      if (!loanRes.rows.length) throw notFound('Loan not found.');
      const loan = loanRes.rows[0];

      // Check for a duplicate key while holding the loan row lock so concurrent
      // retries for the same loan are serialized before any money is moved.
      if (idempotencyKey) {
        const dup = await tx.query('SELECT 1 FROM payments WHERE idempotency_key = $1', [
          idempotencyKey,
        ]);
        if (dup.rowCount) {
          throw conflict('Duplicate submission detected. This payment was already recorded.');
        }
      }

      if (loan.status !== 'active') {
        throw badRequest(
          loan.status === 'fully_paid'
            ? 'This loan is already fully paid.'
            : 'Payments can only be recorded against active loans.',
        );
      }

    const schedRes = await tx.query<ScheduleLockRow>(
      `SELECT id, installment_no, due_on, principal_centavos, interest_centavos,
              penalty_centavos, paid_principal_centavos, paid_interest_centavos, paid_penalty_centavos
         FROM loan_schedule
        WHERE loan_id = $1
        ORDER BY installment_no ASC
          FOR UPDATE`,
      [loanId],
    );
    const schedule = schedRes.rows.map((s) => ({
      id: s.id,
      installmentNo: s.installment_no,
      dueOn: s.due_on,
      principalCentavos: Number(s.principal_centavos),
      interestCentavos: Number(s.interest_centavos),
      penaltyCentavos: Number(s.penalty_centavos),
      paidPrincipalCentavos: Number(s.paid_principal_centavos),
      paidInterestCentavos: Number(s.paid_interest_centavos),
      paidPenaltyCentavos: Number(s.paid_penalty_centavos),
    }));

    // Accrue any overdue monthly penalties as of today and persist them before
    // allocation so the payment (and the loan's outstanding summary) include them.
    const assessedSchedule = assessSchedulePenalties(
      schedule,
      manilaToday(),
      Number(loan.grace_days),
      Number(loan.penalty_rate_pct),
    );
    for (let i = 0; i < schedule.length; i += 1) {
      if (assessedSchedule[i].penaltyCentavos !== schedule[i].penaltyCentavos) {
        await tx.query('UPDATE loan_schedule SET penalty_centavos = $1 WHERE id = $2', [
          assessedSchedule[i].penaltyCentavos,
          schedule[i].id,
        ]);
      }
    }

    const currentRemaining =
      assessedSchedule.reduce(
        (sum, s) =>
          sum +
          Math.max(0, s.principalCentavos - s.paidPrincipalCentavos) +
          Math.max(0, s.interestCentavos - s.paidInterestCentavos) +
          Math.max(0, s.penaltyCentavos - s.paidPenaltyCentavos),
        0,
      );

    if (amountCentavos > currentRemaining) {
      throw badRequest(
        `Payment exceeds the remaining balance of ${formatCentavos(currentRemaining)}.`,
      );
    }

    const allocation = allocatePayment(assessedSchedule, amountCentavos);
    const paymentNo = await nextNo(tx, 'payment_no_seq', 'RCP');

    // Update each touched installment row.
    for (const part of allocation.perInstallment) {
      const target = schedule.find((s) => s.installmentNo === part.installmentNo)!;
      await tx.query(
        `UPDATE loan_schedule
            SET paid_principal_centavos = paid_principal_centavos + $1,
                paid_interest_centavos  = paid_interest_centavos + $2,
                paid_penalty_centavos   = paid_penalty_centavos + $3,
                settled_at = CASE WHEN $4::boolean THEN COALESCE(settled_at, now()) ELSE settled_at END
          WHERE id = $5`,
        [
          part.principalCentavos,
          part.interestCentavos,
          part.penaltyCentavos,
          part.settled,
          target.id,
        ],
      );
    }

    const allocationByNo = new Map(
      allocation.perInstallment.map((part) => [part.installmentNo, part]),
    );
    let newOutPrincipal = 0;
    let newOutInterest = 0;
    let newOutPenalty = 0;
    for (const item of assessedSchedule) {
      const part = allocationByNo.get(item.installmentNo);
      newOutPrincipal += Math.max(
        0,
        item.principalCentavos - item.paidPrincipalCentavos - (part?.principalCentavos ?? 0),
      );
      newOutInterest += Math.max(
        0,
        item.interestCentavos - item.paidInterestCentavos - (part?.interestCentavos ?? 0),
      );
      newOutPenalty += Math.max(
        0,
        item.penaltyCentavos - item.paidPenaltyCentavos - (part?.penaltyCentavos ?? 0),
      );
    }
    const newTotalPaid = Number(loan.total_paid_centavos) + amountCentavos;
    const newStatus: Loan['status'] = allocation.fullyPaid ? 'fully_paid' : 'active';

    await tx.query(
      `UPDATE loans
          SET outstanding_principal_centavos = $1,
              outstanding_interest_centavos  = $2,
              outstanding_penalty_centavos   = $3,
              total_paid_centavos            = $4,
              status                         = $5,
              updated_at                     = now()
        WHERE id = $6`,
      [newOutPrincipal, newOutInterest, newOutPenalty, newTotalPaid, newStatus, loan.id],
    );

    const journalEntryId = await postJournalEntry(tx, {
      entryType: 'payment',
      occurredOn: receivedOn,
      memo: `Payment ${paymentNo} for Loan ${loan.loan_no} (${loan.member_name})`,
      referenceType: 'payment',
      createdBy: actor.id,
      lines: [
        { account: 'CASH_ON_HAND', debitCentavos: amountCentavos, creditCentavos: 0 },
        {
          account: 'LOANS_RECEIVABLE',
          debitCentavos: 0,
          creditCentavos: allocation.principalCentavos,
        },
        {
          account: 'INTEREST_INCOME',
          debitCentavos: 0,
          creditCentavos: allocation.interestCentavos,
        },
        {
          account: 'PENALTY_INCOME',
          debitCentavos: 0,
          creditCentavos: allocation.penaltyCentavos,
        },
      ],
    });

    const allocationJson = {
      principal: allocation.principalCentavos,
      interest: allocation.interestCentavos,
      penalty: allocation.penaltyCentavos,
    };

    const { rows: payRows } = await tx.query<{
      id: string;
      created_at: Date | string;
    }>(
      `INSERT INTO payments (
         payment_no, loan_id, member_id, amount_centavos, received_on,
         method, reference, allocation, journal_entry_id, received_by, idempotency_key
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, created_at`,
      [
        paymentNo,
        loan.id,
        loan.member_id,
        amountCentavos,
        receivedOn,
        method,
        reference,
        JSON.stringify(allocationJson),
        journalEntryId,
        actor.id,
        idempotencyKey,
      ],
    );
    const paymentRow = payRows[0];

    await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
      paymentRow.id,
      journalEntryId,
    ]);

    if (allocation.fullyPaid) {
      const interestBaseCentavos = Number(loan.interest_centavos);
      const maturityOn = loan.maturity_on ?? schedule[schedule.length - 1]?.dueOn ?? receivedOn;
      const onTime = isPatronageOnTime(receivedOn, maturityOn);
      const ratePct = patronageRatePct(onTime);
      const patronageCentavos = computePatronageCentavos(interestBaseCentavos, onTime);
      if (patronageCentavos > 0) {
        const distributionNo = await nextNo(tx, 'patronage_no_seq', 'PAT');
        const patronageJournalId = await postJournalEntry(tx, {
          entryType: 'patronage_distribution',
          occurredOn: receivedOn,
          memo: `Patronage ${distributionNo} for Loan ${loan.loan_no} (${loan.member_name}) - ${ratePct}% of interest, fully paid ${onTime ? 'before' : 'on/after'} due date ${maturityOn}`,
          referenceType: 'patronage',
          createdBy: actor.id,
          lines: [
            {
              account: 'PATRONAGE_DISTRIBUTED',
              debitCentavos: patronageCentavos,
              creditCentavos: 0,
            },
            { account: 'CASH_ON_HAND', debitCentavos: 0, creditCentavos: patronageCentavos },
          ],
        });
        const { rows: patronageRows } = await tx.query<{
          id: string;
          distribution_no: string;
        }>(
          `INSERT INTO patronage_distributions (
             distribution_no, member_id, loan_id, amount_centavos, distributed_on,
             method, reference, note, journal_entry_id, distributed_by, source,
             patronage_rate_pct, interest_base_centavos, on_time
           )
           VALUES ($1, $2, $3, $4, $5, 'cash', $6, $7, $8, $9,
                   'loan_completion', $10, $11, $12)
           RETURNING id, distribution_no`,
          [
            distributionNo,
            loan.member_id,
            loan.id,
            patronageCentavos,
            receivedOn,
            `Loan ${loan.loan_no}`,
            `Cash patronage refund - ${ratePct}% of ${formatCentavos(interestBaseCentavos)} loan interest; fully paid ${onTime ? 'before' : 'on/after'} due date ${maturityOn}`,
            patronageJournalId,
            actor.id,
            ratePct,
            interestBaseCentavos,
            onTime,
          ],
        );
        const patronageRow = patronageRows[0];
        await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
          patronageRow.id,
          patronageJournalId,
        ]);
        await writeAudit(tx, actor, {
          action: 'patronage.create',
          entityType: 'patronage',
          entityId: patronageRow.id,
          after: {
            distributionNo: patronageRow.distribution_no,
            loanId: loan.id,
            loanNo: loan.loan_no,
            memberNo: loan.member_no,
            memberName: loan.member_name,
            amountCentavos: patronageCentavos,
            source: 'loan_completion',
            patronageRatePct: ratePct,
            interestBaseCentavos,
            onTime,
            distributedOn: receivedOn,
            maturityOn,
            paymentNo,
            loanStatus: newStatus,
          },
          ip: clientIp(req) ?? forwardedIp(req),
        });
      }
    }

    await writeAudit(tx, actor, {
      action: 'payment.create',
      entityType: 'payment',
      entityId: paymentRow.id,
      after: {
        paymentNo,
        loanId: loan.id,
        loanNo: loan.loan_no,
        memberNo: loan.member_no,
        memberName: loan.member_name,
        amountCentavos,
        allocation: allocationJson,
        receivedOn,
        method,
        reference,
        remainingBalanceAfterCentavos: allocation.remainingBalanceAfterCentavos,
        loanStatusAfter: newStatus,
      },
      ip: clientIp(req) ?? forwardedIp(req),
    });

    const receipt: PaymentReceipt = {
      id: paymentRow.id,
      paymentNo,
      loanId: loan.id,
      loanNo: loan.loan_no,
      memberId: loan.member_id,
      memberNo: loan.member_no,
      memberName: loan.member_name,
      amountCentavos,
      receivedOn,
      method,
      reference,
      allocation: allocationJson,
      journalEntryId,
      receivedBy: actor.id,
      receivedByName: actor.displayName,
      voidedAt: null,
      voidReason: null,
      createdAt: toIso(paymentRow.created_at),
      loanPrincipalCentavos: Number(loan.principal_centavos),
      loanInterestCentavos: Number(loan.interest_centavos),
      loanTotalPaidAfterCentavos: newTotalPaid,
      loanRemainingBalanceAfterCentavos: allocation.remainingBalanceAfterCentavos,
      loanStatus: newStatus,
    };

    return { payment: receipt, receipt };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This payment was already recorded.');
    }
    throw err;
  }

  json(res, 201, result);
}
