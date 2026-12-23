import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { sendCsv } from '../../_lib/csv';
import { pool } from '../../_lib/db';
import { badRequest, notFound } from '../../_lib/errors';
import { handler, requireMethod } from '../../_lib/http';
import {
  agingCsv,
  financialStatementsCsv,
  memberStatementCsv,
  overdueLoansCsv,
} from '../../_lib/reportCsv';
import {
  buildReports,
  getMemberStatement,
  isUuid,
  resolveReportRange,
} from '../../_lib/reports';

const EXPORT_TYPES = ['fund', 'aging', 'overdue', 'member'] as const;
type ExportType = (typeof EXPORT_TYPES)[number];

function parseExportType(value: unknown): ExportType {
  if (typeof value === 'string' && (EXPORT_TYPES as readonly string[]).includes(value)) {
    return value as ExportType;
  }
  throw badRequest('Report type must be one of: fund, aging, overdue, member.');
}

// GET /api/reports/export?type=fund|aging|overdue|member&from=&to=[&memberId=]
// CSV download for printing and barangay filing. Both roles can read.
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  await requireUser(req);

  const type = parseExportType(req.query.type);

  if (type === 'member') {
    const raw = req.query.memberId;
    const memberId = typeof raw === 'string' ? raw.trim() : '';
    if (!isUuid(memberId)) throw badRequest('Select a valid member.');
    const statement = await getMemberStatement(pool, memberId);
    if (!statement) throw notFound('Member not found.');
    sendCsv(
      res,
      `hiusa-member-statement-${statement.member.memberNo}-${statement.asOfDate}.csv`,
      memberStatementCsv(statement),
    );
    return;
  }

  const range = resolveReportRange(req.query);
  const report = await buildReports(pool, range);

  if (type === 'fund') {
    sendCsv(res, `hiusa-financial-statements-${report.asOfDate}.csv`, financialStatementsCsv(report));
  } else if (type === 'aging') {
    sendCsv(res, `hiusa-loan-aging-${report.asOfDate}.csv`, agingCsv(report));
  } else {
    sendCsv(res, `hiusa-overdue-loans-${report.asOfDate}.csv`, overdueLoansCsv(report));
  }
});
