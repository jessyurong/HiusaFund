import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { pool } from '../../_lib/db';
import { badRequest, notFound } from '../../_lib/errors';
import { handler, json, requireMethod } from '../../_lib/http';
import { getMemberStatement, isUuid } from '../../_lib/reports';

// GET /api/reports/member?memberId= — one member's transparency statement
// (contributions, loans, payments, totals). Both roles can read.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  await requireUser(req);

  const raw = req.query.memberId;
  const memberId = typeof raw === 'string' ? raw.trim() : '';
  if (!isUuid(memberId)) throw badRequest('Select a valid member.');

  const statement = await getMemberStatement(pool, memberId);
  if (!statement) throw notFound('Member not found.');
  json(res, 200, { statement });
});
