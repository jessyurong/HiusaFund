import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { pool } from '../../_lib/db';
import { notFound } from '../../_lib/errors';
import { handler, json, requireMethod } from '../../_lib/http';
import { mapAudit, type AuditRow } from '../../_lib/mappers';
import { manilaToday } from '../../_shared/dates';
import {
  assessSchedulePenalties,
  computeLoanBalances,
  evaluateSchedule,
} from '../../_shared/finance';
import type { Loan, LoanScheduleItem, Payment, PaymentMethod } from '../../_shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LoanDetailRow {
  id: string;
  loan_no: string;
  member_id: string;
  member_no: string;
  member_name: string;
  principal_centavos: number;
  purpose: string | null;
  term_months: number;
  settings_id: string;
  interest_rate_pct: number;
  interest_centavos: number;
  penalty_rate_pct: number;
  grace_days: number;
  max_loan_at_approval: number;
  status: Loan['status'];
  applied_on: string;
  issued_on: string | null;
  maturity_on: string | null;
  void_reason: string | null;
  loan_request_id: string | null;
  loan_request_no: string | null;
  issued_by: string | null;
  issued_by_name: string | null;
  issued_at: Date | string | null;
  exception_reason: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ScheduleDbRow {
  id: string;
  loan_id: string;
  installment_no: number;
  due_on: string;
  principal_centavos: number;
  interest_centavos: number;
  penalty_centavos: number;
  paid_principal_centavos: number;
  paid_interest_centavos: number;
  paid_penalty_centavos: number;
  settled_at: Date | string | null;
}

interface PaymentJoinRow {
  id: string;
  payment_no: string;
  loan_id: string;
  member_id: string;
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

interface LoanPatronageRow {
  distribution_no: string;
  amount_centavos: number;
  distributed_on: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  source: 'manual' | 'loan_completion';
  patronage_rate_pct: number | null;
  interest_base_centavos: number | null;
  on_time: boolean | null;
  voided_at: Date | string | null;
  created_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

// GET /api/loans/:id — full loan, snapshotted settings, evaluated schedule, payments, and audit.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  await requireUser(req);

  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!UUID_RE.test(id)) throw notFound('Loan not found.');

  const loanRes = await pool.query<LoanDetailRow>(
    `SELECT l.*, m.member_no, m.full_name AS member_name,
            s.penalty_rate_pct, s.grace_days,
            lr.request_no AS loan_request_no, iu.display_name AS issued_by_name
       FROM loans l
       JOIN members m ON m.id = l.member_id
       JOIN settings s ON s.id = l.settings_id
       LEFT JOIN loan_requests lr ON lr.id = l.loan_request_id
       LEFT JOIN users iu ON iu.id = l.issued_by
      WHERE l.id = $1`,
    [id],
  );
  if (!loanRes.rows.length) throw notFound('Loan not found.');
  const r = loanRes.rows[0];

  const schedRes = await pool.query<ScheduleDbRow>(
    `SELECT * FROM loan_schedule WHERE loan_id = $1 ORDER BY installment_no ASC`,
    [id],
  );

  const payRes = await pool.query<PaymentJoinRow>(
    `SELECT p.*, u.display_name AS received_by_name
       FROM payments p
       JOIN users u ON u.id = p.received_by
      WHERE p.loan_id = $1
      ORDER BY p.received_on DESC, p.created_at DESC`,
    [id],
  );

  const patronageRes = await pool.query<LoanPatronageRow>(
    `SELECT distribution_no, amount_centavos, distributed_on, method, reference, note,
            source, patronage_rate_pct, interest_base_centavos, on_time, voided_at, created_at
       FROM patronage_distributions
      WHERE loan_id = $1
      ORDER BY created_at DESC
      LIMIT 1`,
    [id],
  );

  const auditRes = await pool.query<AuditRow>(
    `SELECT id, actor_user_id, actor_label, action, entity_type, entity_id,
            before, after, ip, created_at
       FROM audit_log
      WHERE (entity_type = 'loan' AND entity_id = $1)
         OR (entity_type = 'payment' AND after->>'loanId' = $1::text)
      ORDER BY created_at DESC, id DESC
      LIMIT 30`,
    [id],
  );

  const today = manilaToday();
  const graceDays = Number(r.grace_days);
  const rawSchedule = schedRes.rows.map((s) => ({
    id: s.id,
    installmentNo: s.installment_no,
    dueOn: s.due_on,
    principalCentavos: Number(s.principal_centavos),
    interestCentavos: Number(s.interest_centavos),
    penaltyCentavos: Number(s.penalty_centavos),
    paidPrincipalCentavos: Number(s.paid_principal_centavos),
    paidInterestCentavos: Number(s.paid_interest_centavos),
    paidPenaltyCentavos: Number(s.paid_penalty_centavos),
    settledAt: s.settled_at ? toIso(s.settled_at) : null,
  }));

  const assessedSchedule = assessSchedulePenalties(
    rawSchedule,
    today,
    graceDays,
    Number(r.penalty_rate_pct),
  );
  const evaluated = evaluateSchedule(assessedSchedule, today, graceDays);
  const bal = computeLoanBalances(assessedSchedule, today, graceDays);
  const activeBalance = r.status === 'active';

  const loan: Loan = {
    id: r.id,
    loanNo: r.loan_no,
    memberId: r.member_id,
    memberNo: r.member_no,
    memberName: r.member_name,
    principalCentavos: Number(r.principal_centavos),
    purpose: r.purpose,
    termMonths: r.term_months,
    settingsId: r.settings_id,
    interestRatePct: Number(r.interest_rate_pct),
    interestCentavos: Number(r.interest_centavos),
    penaltyRatePct: Number(r.penalty_rate_pct),
    graceDays,
    maxLoanAtApproval: Number(r.max_loan_at_approval),
    outstandingPrincipalCentavos: bal.outstandingPrincipalCentavos,
    outstandingInterestCentavos: bal.outstandingInterestCentavos,
    outstandingPenaltyCentavos: bal.outstandingPenaltyCentavos,
    totalOutstandingCentavos: bal.totalOutstandingCentavos,
    totalPaidCentavos: bal.totalPaidCentavos,
    isOverdue: activeBalance && bal.isOverdue,
    overdueCount: activeBalance ? bal.overdueCount : 0,
    nextDueOn: activeBalance ? bal.nextDueOn : null,
    nextDueCentavos: activeBalance ? bal.nextDueCentavos : 0,
    status: r.status,
    appliedOn: r.applied_on,
    issuedOn: r.issued_on,
    maturityOn: r.maturity_on,
    voidReason: r.void_reason,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    loanRequestId: r.loan_request_id,
    loanRequestNo: r.loan_request_no ?? null,
    issuedById: r.issued_by,
    issuedByName: r.issued_by_name ?? null,
    issuedAt: r.issued_at ? toIso(r.issued_at) : null,
    exceptionReason: r.exception_reason ?? null,
  };

  const schedule: LoanScheduleItem[] = evaluated.map((s) => ({
    id: s.id ?? '',
    loanId: r.id,
    installmentNo: s.installmentNo,
    dueOn: s.dueOn,
    principalCentavos: s.principalCentavos,
    interestCentavos: s.interestCentavos,
    penaltyCentavos: s.penaltyCentavos,
    paidPrincipalCentavos: s.paidPrincipalCentavos,
    paidInterestCentavos: s.paidInterestCentavos,
    paidPenaltyCentavos: s.paidPenaltyCentavos,
    totalDueCentavos: s.totalDueCentavos,
    totalPaidCentavos: s.totalPaidCentavos,
    remainingPrincipalCentavos: s.remainingPrincipalCentavos,
    remainingInterestCentavos: s.remainingInterestCentavos,
    remainingPenaltyCentavos: s.remainingPenaltyCentavos,
    remainingCentavos: s.remainingCentavos,
    status: s.status,
    isOverdue: s.isOverdue,
    overdueDays: s.overdueDays,
    overdueMonths: s.overdueMonths,
    settledAt: s.settledAt ?? null,
  }));

  const payments: Payment[] = payRes.rows.map((p) => ({
    id: p.id,
    paymentNo: p.payment_no,
    loanId: p.loan_id,
    loanNo: r.loan_no,
    memberId: p.member_id,
    memberNo: r.member_no,
    memberName: r.member_name,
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

  const patronageRow = patronageRes.rows[0] ?? null;
  const patronage = patronageRow
    ? {
        distributionNo: patronageRow.distribution_no,
        amountCentavos: Number(patronageRow.amount_centavos),
        distributedOn: patronageRow.distributed_on,
        method: patronageRow.method,
        reference: patronageRow.reference,
        note: patronageRow.note,
        source: patronageRow.source,
        patronageRatePct:
          patronageRow.patronage_rate_pct === null ? null : Number(patronageRow.patronage_rate_pct),
        interestBaseCentavos:
          patronageRow.interest_base_centavos === null
            ? null
            : Number(patronageRow.interest_base_centavos),
        onTime: patronageRow.on_time,
        voidedAt: patronageRow.voided_at ? toIso(patronageRow.voided_at) : null,
        createdAt: toIso(patronageRow.created_at),
      }
    : null;

  json(res, 200, { loan, schedule, payments, patronage, audit: auditRes.rows.map(mapAudit) });
});
