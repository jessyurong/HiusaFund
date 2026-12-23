import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireRole, requireUser, forwardedIp } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { conflict, forbidden, notFound } from '../../_lib/errors';
import { handler, json, readBody, requireMethod, clientIp } from '../../_lib/http';
import { UUID_RE } from '../users/index';
import { loanRequestSnapshot, mapLoanRequest } from '../../_lib/mappers';
import { requireOneOf, requireString } from '../../_lib/validate';
import { manilaToday } from '../../_shared/dates';
import {
  LOAN_REQUEST_REVIEW_ROLES,
  canAccessLoanRequests,
  canDecideLoanRequest,
} from '../../_shared/domain';
import { fetchLoanRequest } from './index';

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'PATCH');
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!UUID_RE.test(id)) throw notFound('Loan request not found.');

  if (req.method === 'GET') {
    await getLoanRequest(req, res, id);
  } else {
    await decideLoanRequest(req, res, id);
  }
});

// GET /api/loan-requests/:id — own request for treasurer/secretary; all for reviewers.
async function getLoanRequest(
  req: VercelRequest,
  res: VercelResponse,
  id: string,
): Promise<void> {
  const actor = await requireUser(req);
  if (!canAccessLoanRequests(actor.role)) throw forbidden();

  const row = await fetchLoanRequest(pool, id);
  if (!row) throw notFound('Loan request not found.');

  if (actor.role === 'treasurer' || actor.role === 'secretary') {
    if (row.requester_user_id !== actor.id) {
      throw forbidden('You can only view your own loan requests.');
    }
  }

  json(res, 200, { request: mapLoanRequest(row) });
}

// PATCH /api/loan-requests/:id
// body: { action: 'approve' } | { action: 'reject', rejectionReason: '...' }
async function decideLoanRequest(
  req: VercelRequest,
  res: VercelResponse,
  id: string,
): Promise<void> {
  const actor = await requireRole(req, LOAN_REQUEST_REVIEW_ROLES);
  const body = readBody(req);
  const action = requireOneOf(body.action, 'Action', ['approve', 'reject'] as const);
  const rejectionReason =
    action === 'reject' ? requireString(body.rejectionReason, 'Rejection reason', 1000) : null;

  const ip = clientIp(req) ?? forwardedIp(req);
  const updated = await withTransaction(async (tx) => {
    const before = await fetchLoanRequest(tx, id, true);
    if (!before) throw notFound('Loan request not found.');

    if (before.requester_user_id === actor.id) {
      throw forbidden('You cannot approve or reject your own loan request.');
    }
    if (
      !canDecideLoanRequest(
        { id: actor.id, role: actor.role },
        { requesterId: before.requester_user_id, requesterRole: before.requester_role },
      )
    ) {
      if (before.requester_role === 'president') {
        throw forbidden('President loan requests require super admin approval.');
      }
      throw forbidden();
    }
    if (before.status !== 'PENDING') {
      throw conflict('This loan request has already been processed.');
    }

    const nextStatus = action === 'approve' ? 'APPROVED' : 'REJECTED';
    const { rowCount } = await tx.query(
      `UPDATE loan_requests
          SET status = $2,
              approver_user_id = $3,
              approved_on = $4,
              approved_at = now(),
              rejection_reason = $5,
              updated_at = now()
        WHERE id = $1
          AND status = 'PENDING'`,
      [id, nextStatus, actor.id, manilaToday(), rejectionReason],
    );
    if (rowCount === 0) {
      throw conflict('This loan request has already been processed.');
    }

    const after = await fetchLoanRequest(tx, id);
    if (!after) throw notFound('Loan request not found.');
    await writeAudit(tx, actor, {
      action: nextStatus === 'APPROVED' ? 'loan_request.approve' : 'loan_request.reject',
      entityType: 'loan_request',
      entityId: id,
      before: loanRequestSnapshot(before),
      after: loanRequestSnapshot(after),
      ip,
    });
    return after;
  });

  json(res, 200, { request: mapLoanRequest(updated) });
}
