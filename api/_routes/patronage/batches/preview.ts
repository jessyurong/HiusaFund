import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireRole } from '../../../_lib/auth';
import { pool } from '../../../_lib/db';
import { badRequest } from '../../../_lib/errors';
import { handler, json, readBody, requireMethod } from '../../../_lib/http';
import { computePatronagePreview } from '../../../_lib/patronage';
import {
  requireCentavos,
  requireDate,
  requireOneOf,
} from '../../../_lib/validate';
import { manilaToday } from '../../../_shared/dates';

// POST /api/patronage/batches/preview — treasurer only. Read-only worksheet:
// weights from interest paid in the period, allocations, available cash and
// period surplus before patronage. No entries are written.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'POST');
  await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const periodStart = requireDate(body.periodStart, 'Period start');
  const periodEnd = requireDate(body.periodEnd, 'Period end');
  if (periodStart > periodEnd) throw badRequest('Period start cannot be after the period end.');
  if (periodEnd > manilaToday()) throw badRequest('Period end cannot be in the future.');

  requireOneOf(body.basis ?? 'interest_paid', 'Basis', ['interest_paid'] as const);
  const poolCentavos = requireCentavos(body.poolPesos ?? body.pool, 'Pool');

  const preview = await computePatronagePreview(pool, periodStart, periodEnd, poolCentavos);
  json(res, 200, { preview });
});
