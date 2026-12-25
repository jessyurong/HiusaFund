import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireRole, requireUser, forwardedIp } from '../../_lib/auth';
import { withTransaction, pool, type Queryable } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { handler, json, readBody, requireMethod, clientIp } from '../../_lib/http';
import { badRequest, forbidden } from '../../_lib/errors';
import {
  mapLoanRequest,
  loanRequestSnapshot,
  type LoanRequestRow,
} from '../../_lib/mappers';
import {
  optionalString,
  parseLimit,
  requireCentavos,
  requireDate,
  requireIntegerInRange,
  requireOneOf,
  requireString,
} from '../../_lib/validate';
import { manilaToday } from '../../_shared/dates';
import { isValidLoanTermMonths } from '../../_shared/finance';
import {
  LOAN_REQUEST_CREATE_ROLES,
  LOAN_REQUEST_STATUS_VALUES,
  canAccessLoanRequests,
  canCreateLoanRequest,
  canReviewLoanRequests,
  type LoanRequestStatus,
} from '../../_shared/domain';

export const LOAN_REQUEST_SELECT = `
  SELECT lr.id, lr.request_no, lr.requester_user_id, lr.requester_name,
         u.role AS requester_role, lr.member_id, m.member_no, m.full_name AS member_name,
         lr.loan_amount_centavos, lr.term_months, lr.purpose, lr.remarks, lr.request_date,
         lr.status, lr.approver_user_id, au.display_name AS approver_name,
         lr.approved_on, lr.approved_at, lr.rejection_reason,
         lr.loan_id, l.loan_no,
         lr.created_at, lr.updated_at
    FROM loan_requests lr
    JOIN users u ON u.id = lr.requester_user_id
    JOIN members m ON m.id = lr.member_id
    LEFT JOIN users au ON au.id = lr.approver_user_id
    LEFT JOIN loans l ON l.id = lr.loan_id
`;

export async function fetchLoanRequest(
  db: Queryable,
  id: string,
  forUpdate = false,
): Promise<LoanRequestRow | null> {
  const { rows } = await db.query<LoanRequestRow>(
    `${LOAN_REQUEST_SELECT} WHERE lr.id = $1${forUpdate ? ' FOR UPDATE OF lr' : ''}`,
    [id],
  );
  return rows[0] ?? null;
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await listLoanRequests(req, res);
  } else {
    await createLoanRequest(req, res);
  }
});

// GET /api/loan-requests?status=PENDING|APPROVED|REJECTED
// Treasurer/secretary see their own requests; president/super admin see all.
async function listLoanRequests(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireUser(req);
  if (!canAccessLoanRequests(actor.role)) throw forbidden();

  const params: unknown[] = [];
  const where: string[] = [];

  const statusRaw = req.query.status;
  if (statusRaw !== undefined && statusRaw !== '') {
    const status = requireOneOf<LoanRequestStatus>(
      statusRaw,
      'Status',
      LOAN_REQUEST_STATUS_VALUES,
    );
    params.push(status);
    where.push(`lr.status = $${params.length}`);
  }

  const scopeAll = req.query.scope === 'all';

  if (!canReviewLoanRequests(actor.role) && !scopeAll) {
    params.push(actor.id);
    where.push(`lr.requester_user_id = $${params.length}`);
  }

  const limit = parseLimit(req.query.limit, 100, 200);
  params.push(limit);

  const { rows } = await pool.query<LoanRequestRow>(
    `${LOAN_REQUEST_SELECT}
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY lr.created_at DESC, lr.id DESC
     LIMIT $${params.length}`,
    params,
  );

  json(res, 200, { requests: rows.map(mapLoanRequest) });
}

// POST /api/loan-requests — treasurer, secretary, or president
async function createLoanRequest(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, LOAN_REQUEST_CREATE_ROLES);
  if (!canCreateLoanRequest(actor.role)) throw forbidden();
  const body = readBody(req);

  const memberId = requireString(body.memberId, 'Member', 64);
  const termMonths = requireIntegerInRange(body.termMonths, 'Term (months)', 1, 60);
  if (!isValidLoanTermMonths(termMonths)) {
    throw badRequest('Term must be a multiple of 5 months (5, 10, 15, ... up to 60).');
  }
  const purpose = requireString(body.purpose, 'Purpose', 300);
  const remarks = optionalString(body.remarks, 'Remarks', 1000);
  const requestDate = requireDate(body.requestDate, 'Request date', manilaToday());
  const amountInput =
    body.loanAmountPesos ?? body.amountPesos ?? body.loanAmountCentavos;
  const loanAmountCentavos = requireCentavos(amountInput, 'Loan amount');

  const ip = clientIp(req) ?? forwardedIp(req);
  const created = await withTransaction(async (tx) => {
    const member = await tx.query<{ id: string }>(
      'SELECT id FROM members WHERE id = $1',
      [memberId],
    );
    if (member.rowCount === 0) throw badRequest('Member not found.');

    const requestNo = await nextNo(tx, 'loan_request_no_seq', 'LR');
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO loan_requests (
         request_no, requester_user_id, requester_name, member_id,
         loan_amount_centavos, term_months, purpose, remarks, request_date, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING')
       RETURNING id`,
      [
        requestNo,
        actor.id,
        actor.displayName,
        memberId,
        loanAmountCentavos,
        termMonths,
        purpose,
        remarks,
        requestDate,
      ],
    );
    const row = await fetchLoanRequest(tx, rows[0].id);
    if (!row) throw new Error('Loan request was not created.');
    await writeAudit(tx, actor, {
      action: 'loan_request.create',
      entityType: 'loan_request',
      entityId: row.id,
      after: loanRequestSnapshot(row),
      ip,
    });
    return row;
  });

  json(res, 201, { request: mapLoanRequest(created) });
}
