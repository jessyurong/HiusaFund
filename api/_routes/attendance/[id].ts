import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import {
  assertMembersExist,
  getMeetingById,
  meetingSnapshot,
  parseAttendanceRecords,
} from '../../_lib/attendance';
import { optionalString, requireDate, requireString } from '../../_lib/validate';
import { chargeAbsencePenalty, voidAbsencePenaltyForMeeting } from '../../_lib/fees';
import { manilaToday } from '../../_shared/dates';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'PATCH');

  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!UUID_RE.test(id)) throw notFound('Meeting not found.');

  if (req.method === 'GET') {
    await getMeeting(req, res, id);
  } else {
    await updateMeeting(req, res, id);
  }
});

// GET /api/attendance/:id — meeting with records
async function getMeeting(req: VercelRequest, res: VercelResponse, id: string): Promise<void> {
  await requireUser(req);
  const meeting = await getMeetingById(pool, id);
  if (!meeting) throw notFound('Meeting not found.');
  json(res, 200, { meeting });
}

// PATCH /api/attendance/:id — treasurer only. Edits meeting fields and/or attendance records.
async function updateMeeting(req: VercelRequest, res: VercelResponse, id: string): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'secretary', 'super_admin']);
  const body = readBody(req);

  const hasMeetingDate = 'meetingDate' in body;
  const hasTitle = 'title' in body;
  const hasNotes = 'notes' in body;
  const hasRecords = 'records' in body;

  const meetingDate = hasMeetingDate ? requireDate(body.meetingDate, 'Meeting date') : null;
  const title = hasTitle ? requireString(body.title, 'Meeting title', 200) : null;
  const notes = hasNotes ? optionalString(body.notes, 'Meeting notes', 2000) : null;
  const records = hasRecords ? parseAttendanceRecords(body.records, true) : [];

  if (!hasMeetingDate && !hasTitle && !hasNotes && !hasRecords) {
    const current = await getMeetingById(pool, id);
    if (!current) throw notFound('Meeting not found.');
    json(res, 200, { meeting: current, changed: false });
    return;
  }

  let result: { meeting: Awaited<ReturnType<typeof getMeetingById>>; changed: boolean };
  try {
    result = await withTransaction(async (tx) => {
      const locked = await tx.query<{ id: string }>(
        'SELECT id FROM meetings WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!locked.rowCount) throw notFound('Meeting not found.');

      const before = await getMeetingById(tx, id);
      if (!before) throw notFound('Meeting not found.');

      const sets: string[] = [];
      const params: unknown[] = [];
      if (hasMeetingDate) {
        params.push(meetingDate);
        sets.push(`meeting_date = $${params.length}`);
      }
      if (hasTitle) {
        params.push(title);
        sets.push(`title = $${params.length}`);
      }
      if (hasNotes) {
        params.push(notes);
        sets.push(`notes = $${params.length}`);
      }
      if (sets.length > 0) {
        params.push(actor.id);
        sets.push(`updated_by = $${params.length}`);
        params.push(id);
        await tx.query(
          `UPDATE meetings SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`,
          params,
        );
      }

      if (hasRecords) {
        await assertMembersExist(
          tx,
          records.map((record) => record.memberId),
        );
        for (const record of records) {
          if (record.status === null) {
            await tx.query(
              'DELETE FROM attendance_records WHERE meeting_id = $1 AND member_id = $2',
              [id, record.memberId],
            );
          } else {
            await tx.query(
              `INSERT INTO attendance_records (meeting_id, member_id, status, note, recorded_by)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (meeting_id, member_id) DO UPDATE
                 SET status = EXCLUDED.status,
                     note = EXCLUDED.note,
                     recorded_by = EXCLUDED.recorded_by,
                     updated_at = now()`,
              [id, record.memberId, record.status, record.note, actor.id],
            );
          }
        }
      }

      const after = await getMeetingById(tx, id);
      if (!after) throw badRequest('Could not load the saved meeting.');

      if (hasRecords) {
        const ip = clientIp(req) ?? forwardedIp(req);
        const afterStatus = new Map(after.records.map((r) => [r.memberId, r.status]));
        for (const record of after.records) {
          if (record.status !== 'absent') continue;
          await chargeAbsencePenalty(tx, {
            meetingId: id,
            meetingDate: after.meetingDate,
            memberId: record.memberId,
            memberNo: record.memberNo ?? '',
            memberName: record.memberName ?? '',
            actor,
            ip,
          });
        }
        for (const record of before.records) {
          if (record.status !== 'absent' || afterStatus.get(record.memberId) === 'absent') continue;
          await voidAbsencePenaltyForMeeting(tx, {
            meetingId: id,
            memberId: record.memberId,
            occurredOn: manilaToday(),
            actor,
            ip,
          });
        }
      }

      await writeAudit(tx, actor, {
        action: 'meeting.update',
        entityType: 'meeting',
        entityId: id,
        before: meetingSnapshot(before),
        after: meetingSnapshot(after),
        ip: clientIp(req) ?? forwardedIp(req),
      });

      return { meeting: after, changed: true };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'meeting_date')) {
      throw conflict('A meeting already exists for that date.');
    }
    throw err;
  }

  if (!result.meeting) throw notFound('Meeting not found.');
  json(res, 200, { meeting: result.meeting, changed: result.changed });
}
