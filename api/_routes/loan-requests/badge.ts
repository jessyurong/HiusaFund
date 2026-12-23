import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireRole } from '../../_lib/auth';
import { pool } from '../../_lib/db';
import { handler, json, requireMethod } from '../../_lib/http';
import { LOAN_REQUEST_REVIEW_ROLES } from '../../_shared/domain';

// GET /api/loan-requests/badge
// Count of pending requests awaiting this reviewer's approval:
// - super admin: every pending request not filed by self
// - president: pending requests from other officers (not self, not other presidents)
async function badgeCount(req: VercelRequest, res: VercelResponse): Promise<void> {
  requireMethod(req, 'GET');
  const actor = await requireRole(req, LOAN_REQUEST_REVIEW_ROLES);

  if (actor.role === 'super_admin') {
    const { rows } = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM loan_requests
        WHERE status = 'PENDING'
          AND requester_user_id <> $1`,
      [actor.id],
    );
    json(res, 200, { count: Number(rows[0]?.count ?? 0) });
    return;
  }

  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM loan_requests lr
       JOIN users u ON u.id = lr.requester_user_id
      WHERE lr.status = 'PENDING'
        AND lr.requester_user_id <> $1
        AND u.role <> 'president'`,
    [actor.id],
  );
  json(res, 200, { count: Number(rows[0]?.count ?? 0) });
}

export default handler(badgeCount);
