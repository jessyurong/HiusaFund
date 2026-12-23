import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { badRequest } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import {
  getActiveSettings,
  mapSettings,
  type SettingsRow,
} from '../../_lib/ledger';
import {
  optionalString,
  requireBoolean,
  requireCentavos,
  requireDate,
  requireIntegerInRange,
  requireNumberInRange,
} from '../../_lib/validate';
import { manilaToday } from '../../../shared/dates';

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await getSettings(req, res);
  } else {
    await createSettings(req, res);
  }
});

// GET /api/settings — current version (as of Manila today) and full history.
async function getSettings(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);
  const today = manilaToday();
  const current = await getActiveSettings(pool, today);
  const history = await pool.query<SettingsRow>(
    `SELECT * FROM settings
      ORDER BY effective_from DESC, created_at DESC, id DESC`,
  );

  json(res, 200, {
    settings: current ? mapSettings(current) : null,
    history: history.rows.map(mapSettings),
    asOfDate: today,
  });
}

// POST /api/settings — treasurer only. Saves a new append-only settings version.
async function createSettings(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const effectiveFrom = requireDate(body.effectiveFrom, 'Effective date', manilaToday());
  const interestRatePct = requireNumberInRange(
    body.interestRatePct,
    'Interest rate',
    0,
    100,
    3,
  );
  const penaltyRatePct = requireNumberInRange(
    body.penaltyRatePct,
    'Penalty rate',
    0,
    100,
    3,
  );
  const graceDays = requireIntegerInRange(body.graceDays, 'Grace days', 0, 365);
  const maxLoanCentavos = requireCentavos(
    body.maxLoanPesos ?? body.maxLoan,
    'Maximum loan',
  );
  const attendanceWindowSize = requireIntegerInRange(
    body.attendanceWindowSize,
    'Attendance window',
    1,
    24,
  );
  const attendanceRequiredCount = requireIntegerInRange(
    body.attendanceRequiredCount,
    'Required attendance',
    1,
    24,
  );
  if (attendanceRequiredCount > attendanceWindowSize) {
    throw badRequest('Required attendance count cannot exceed the attendance window size.');
  }
  const countLateAsPresent = requireBoolean(body.countLateAsPresent, 'Count late as present');
  const countExcusedAsPresent = requireBoolean(
    body.countExcusedAsPresent,
    'Count excused as present',
  );
  const note = optionalString(body.note, 'Note', 500);

  const created = await withTransaction(async (tx) => {
    const current = await getActiveSettings(tx, effectiveFrom);
    const { rows } = await tx.query<SettingsRow>(
      `INSERT INTO settings (
         effective_from, interest_rate_pct, penalty_rate_pct, grace_days, max_loan_centavos,
         attendance_required_count, attendance_window_size,
         count_late_as_present, count_excused_as_present, note, created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        effectiveFrom,
        interestRatePct,
        penaltyRatePct,
        graceDays,
        maxLoanCentavos,
        attendanceRequiredCount,
        attendanceWindowSize,
        countLateAsPresent,
        countExcusedAsPresent,
        note,
        actor.id,
      ],
    );
    const saved = rows[0];

    await writeAudit(tx, actor, {
      action: 'settings.create',
      entityType: 'settings',
      entityId: saved.id,
      before: current ? { ...mapSettings(current) } : null,
      after: { ...mapSettings(saved) },
      ip: clientIp(req) ?? forwardedIp(req),
    });
    return saved;
  });

  json(res, 201, { settings: mapSettings(created) });
}
