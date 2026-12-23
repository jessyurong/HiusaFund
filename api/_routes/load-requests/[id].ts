import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireRole, requireUser, forwardedIp } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { conflict, forbidden, notFound } from '../../_lib/errors';
import { handler, json, readBody, requireMethod, clientIp } from '../../_lib/http';
import { UUID_RE } from '../users/index';
import { loadRequestSnapshot, mapLoadRequest } from '../../_lib/mappers';
import { requireOneOf, requireString } from '../../_lib/validate';
import { manilaToday } from '../../_shared/dates';
import {
  LOAD_REQUEST_REVIEW_ROLES,
  canAccessLoadRequests,
  canDecideLoadRequest,
} from '../../_shared/domain';
import { fetchLoadRequest } from './index';

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'PATCH');
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!UUID_RE.test(id)) throw notFound('Load request not found.');

  if (req.method === 'GET') {
    await getLoadRequest(req, res, id);
  } else {
    await decideLoadRequest(req, res, id);
  }
});

// GET /api/load-requests/:id — own request for treasurer/secretary; all for reviewers.
async function getLoadRequest(
  req: VercelRequest,
  res: VercelResponse,
  id: string,
): Promise<void> {
  const actor = await requireUser(req);
  if (!canAccessLoadRequests(actor.role)) throw forbidden();

  const row = await fetchLoadRequest(pool, id);
  if (!row) throw notFound('Load request not found.');

  if (actor.role === 'treasurer' || actor.role === 'secretary') {
    if (row.requester_user_id !== actor.id) {
      throw forbidden('You can only view your own load requests.');
    }
  }

  json(res, 200, { request: mapLoadRequest(row) });
}

// PATCH /api/load-requests/:id
// body: { action: 'approve' } | { action: 'reject', rejectionReason: '...' }
async function decideLoadRequest(
  req: VercelRequest,
  res: VercelResponse,
  id: string,
): Promise<void> {
  const actor = await requireRole(req, LOAD_REQUEST_REVIEW_ROLES);
  const body = readBody(req);
  const action = requireOneOf(body.action, 'Action', ['approve', 'reject'] as const);
  const rejectionReason =
    action === 'reject' ? requireString(body.rejectionReason, 'Rejection reason', 1000) : null;

  const ip = clientIp(req) ?? forwardedIp(req);
  const updated = await withTransaction(async (tx) => {
    const before = await fetchLoadRequest(tx, id, true);
    if (!before) throw notFound('Load request not found.');

    if (before.requester_user_id === actor.id) {
      throw forbidden('You cannot approve or reject your own load request.');
    }
    if (
      !canDecideLoadRequest(
        { id: actor.id, role: actor.role },
        { requesterId: before.requester_user_id, requesterRole: before.requester_role },
      )
    ) {
      if (before.requester_role === 'president') {
        throw forbidden('President load requests require super admin approval.');
      }
      throw forbidden();
    }
    if (before.status !== 'PENDING') {
      throw conflict('This load request has already been processed.');
    }

    const nextStatus = action === 'approve' ? 'APPROVED' : 'REJECTED';
    const { rowCount } = await tx.query(
      `UPDATE load_requests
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
      throw conflict('This load request has already been processed.');
    }

    const after = await fetchLoadRequest(tx, id);
    if (!after) throw notFound('Load request not found.');
    await writeAudit(tx, actor, {
      action: nextStatus === 'APPROVED' ? 'load_request.approve' : 'load_request.reject',
      entityType: 'load_request',
      entityId: id,
      before: loadRequestSnapshot(before),
      after: loadRequestSnapshot(after),
      ip,
    });
    return after;
  });

  json(res, 200, { request: mapLoadRequest(updated) });
}
