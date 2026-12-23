import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { getActiveSettings } from '../../_lib/ledger';
import { chargeAbsencePenalty } from '../../_lib/fees';
import {
  assertMembersExist,
  getMeetingById,
  listMeetings,
  meetingSnapshot,
  parseAttendanceRecords,
  rulesFromSettingsRow,
} from '../../_lib/attendance';
import {
  optionalString,
  parseLimit,
  requireDate,
} from '../../_lib/validate';
import { manilaToday } from '../../_shared/dates';
import type { Meeting } from '../../_shared/domain';

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await getAttendanceOverview(req, res);
  } else {
    await createMeeting(req, res);
  }
});

// GET /api/attendance?asOf=&limit= — meetings newest first with their attendance.
async function getAttendanceOverview(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);

  const rawAsOf = typeof req.query.asOf === 'string' ? req.query.asOf : undefined;
  const asOfDate = requireDate(rawAsOf, 'As of date', manilaToday());
  const limit = parseLimit(req.query.limit, 50, 200);
  const settingsRow = await getActiveSettings(pool, asOfDate);
  const meetings = await listMeetings(pool, asOfDate, limit);

  json(res, 200, {
    meetings,
    asOfDate,
    rules: rulesFromSettingsRow(settingsRow),
  });
}

// POST /api/attendance — treasurer only. Creates a meeting and optional attendance records.
async function createMeeting(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'secretary', 'super_admin']);
  const body = readBody(req);

  const meetingDate = requireDate(body.meetingDate, 'Meeting date', manilaToday());
  const title = optionalString(body.title, 'Meeting title', 200) ?? 'Monthly meeting';
  const notes = optionalString(body.notes, 'Meeting notes', 2000);
  const records = parseAttendanceRecords(body.records, false);

  let created: Meeting;
  try {
    created = await withTransaction(async (tx) => {
      await assertMembersExist(
        tx,
        records.map((record) => record.memberId),
      );

      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO meetings (meeting_date, title, notes, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $4)
         RETURNING id`,
        [meetingDate, title, notes, actor.id],
      );
      const meetingId = inserted.rows[0].id;

      for (const record of records) {
        if (record.status === null) continue;
        await tx.query(
          `INSERT INTO attendance_records (meeting_id, member_id, status, note, recorded_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [meetingId, record.memberId, record.status, record.note, actor.id],
        );
      }

      const meeting = await getMeetingById(tx, meetingId);
      if (!meeting) throw badRequest('Could not load the saved meeting.');

      const ip = clientIp(req) ?? forwardedIp(req);
      for (const record of meeting.records) {
        if (record.status !== 'absent') continue;
        await chargeAbsencePenalty(tx, {
          meetingId,
          meetingDate,
          memberId: record.memberId,
          memberNo: record.memberNo ?? '',
          memberName: record.memberName ?? '',
          actor,
          ip,
        });
      }

      await writeAudit(tx, actor, {
        action: 'meeting.create',
        entityType: 'meeting',
        entityId: meetingId,
        after: meetingSnapshot(meeting),
        ip: clientIp(req) ?? forwardedIp(req),
      });
      return meeting;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'meeting_date')) {
      throw conflict('A meeting already exists for that date.');
    }
    throw err;
  }

  json(res, 201, { meeting: created });
}
