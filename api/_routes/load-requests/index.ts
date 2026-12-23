import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireRole, requireUser, forwardedIp } from '../../_lib/auth';
import { withTransaction, pool, type Queryable } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { handler, json, readBody, requireMethod, clientIp } from '../../_lib/http';
import { badRequest, forbidden } from '../../_lib/errors';
import {
  mapLoadRequest,
  loadRequestSnapshot,
  type LoadRequestRow,
} from '../../_lib/mappers';
import {
  optionalString,
  parseLimit,
  requireCentavos,
  requireDate,
  requireOneOf,
  requireString,
} from '../../_lib/validate';
import { manilaToday } from '../../_shared/dates';
import {
  LOAD_REQUEST_CREATE_ROLES,
  LOAD_REQUEST_STATUS_VALUES,
  canAccessLoadRequests,
  canCreateLoadRequest,
  canReviewLoadRequests,
  type LoadRequestStatus,
} from '../../_shared/domain';

const PHONE_CHARS_RE = /^[0-9+\-\s()]{7,20}$/;

function requireMobileNumber(value: unknown): string {
  const mobile = requireString(value, 'Mobile number', 30);
  if (!PHONE_CHARS_RE.test(mobile)) {
    throw badRequest('Mobile number may only contain digits, spaces, +, -, and ().');
  }
  const digits = mobile.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) {
    throw badRequest('Enter a valid mobile number (7–15 digits).');
  }
  return mobile;
}

export const LOAD_REQUEST_SELECT = `
  SELECT lr.id, lr.request_no, lr.requester_user_id, lr.requester_name,
         u.role AS requester_role, lr.mobile_number, lr.network_provider,
         lr.load_amount_centavos, lr.purpose, lr.remarks, lr.request_date,
         lr.status, lr.approver_user_id, au.display_name AS approver_name,
         lr.approved_on, lr.approved_at, lr.rejection_reason,
         lr.created_at, lr.updated_at
    FROM load_requests lr
    JOIN users u ON u.id = lr.requester_user_id
    LEFT JOIN users au ON au.id = lr.approver_user_id
`;

export async function fetchLoadRequest(
  db: Queryable,
  id: string,
  forUpdate = false,
): Promise<LoadRequestRow | null> {
  const { rows } = await db.query<LoadRequestRow>(
    `${LOAD_REQUEST_SELECT} WHERE lr.id = $1${forUpdate ? ' FOR UPDATE OF lr' : ''}`,
    [id],
  );
  return rows[0] ?? null;
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await listLoadRequests(req, res);
  } else {
    await createLoadRequest(req, res);
  }
});

// GET /api/load-requests?status=PENDING|APPROVED|REJECTED
// Treasurer/secretary see their own requests; president/super admin see all.
async function listLoadRequests(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireUser(req);
  if (!canAccessLoadRequests(actor.role)) throw forbidden();

  const params: unknown[] = [];
  const where: string[] = [];

  const statusRaw = req.query.status;
  if (statusRaw !== undefined && statusRaw !== '') {
    const status = requireOneOf<LoadRequestStatus>(
      statusRaw,
      'Status',
      LOAD_REQUEST_STATUS_VALUES,
    );
    params.push(status);
    where.push(`lr.status = $${params.length}`);
  }

  if (!canReviewLoadRequests(actor.role)) {
    params.push(actor.id);
    where.push(`lr.requester_user_id = $${params.length}`);
  }

  const limit = parseLimit(req.query.limit, 100, 200);
  params.push(limit);

  const { rows } = await pool.query<LoadRequestRow>(
    `${LOAD_REQUEST_SELECT}
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY lr.created_at DESC, lr.id DESC
     LIMIT $${params.length}`,
    params,
  );

  json(res, 200, { requests: rows.map(mapLoadRequest) });
}

// POST /api/load-requests — treasurer, secretary, or president
async function createLoadRequest(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, LOAD_REQUEST_CREATE_ROLES);
  if (!canCreateLoadRequest(actor.role)) throw forbidden();
  const body = readBody(req);

  const mobileNumber = requireMobileNumber(body.mobileNumber);
  const networkProvider = requireString(body.networkProvider, 'Network provider', 60);
  const purpose = requireString(body.purpose, 'Purpose', 300);
  const remarks = optionalString(body.remarks, 'Remarks', 1000);
  const requestDate = requireDate(body.requestDate, 'Request date', manilaToday());
  const amountInput =
    body.loadAmountPesos ?? body.loadAmount ?? body.amountPesos ?? body.loadAmountCentavos;
  const loadAmountCentavos = requireCentavos(amountInput, 'Load amount');

  const ip = clientIp(req) ?? forwardedIp(req);
  const created = await withTransaction(async (tx) => {
    const requestNo = await nextNo(tx, 'load_request_no_seq', 'LR');
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO load_requests (
         request_no, requester_user_id, requester_name, mobile_number, network_provider,
         load_amount_centavos, purpose, remarks, request_date, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING')
       RETURNING id`,
      [
        requestNo,
        actor.id,
        actor.displayName,
        mobileNumber,
        networkProvider,
        loadAmountCentavos,
        purpose,
        remarks,
        requestDate,
      ],
    );
    const row = await fetchLoadRequest(tx, rows[0].id);
    if (!row) throw new Error('Load request was not created.');
    await writeAudit(tx, actor, {
      action: 'load_request.create',
      entityType: 'load_request',
      entityId: row.id,
      after: loadRequestSnapshot(row),
      ip,
    });
    return row;
  });

  json(res, 201, { request: mapLoadRequest(created) });
}
