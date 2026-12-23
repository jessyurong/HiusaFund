import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { pool } from '../../_lib/db';
import { handler, json, requireMethod } from '../../_lib/http';
import { buildReports, resolveReportRange } from '../../_lib/reports';

// GET /api/reports?from=&to= — fund position, period activity, and loan aging.
// Both roles can read (auditor is read-only).
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  await requireUser(req);

  const range = resolveReportRange(req.query);
  const report = await buildReports(pool, range);
  json(res, 200, report);
});
