import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { notFound } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { mapAudit, mapMember, type AuditRow, type MemberRow } from '../../_lib/mappers';
import { optionalPhone, optionalString, requireDate, requireOneOf, requireString } from '../../_lib/validate';
import { getActiveSettings } from '../../_lib/ledger';
import {
  getMemberAttendanceHistory,
  getMemberAttendanceSummary,
} from '../../_lib/attendance';
import { manilaToday } from '../../../shared/dates';
import type { Member, MemberAttendanceHistoryItem } from '../../../shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'PATCH');

  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!UUID_RE.test(id)) throw notFound('Member not found.');

  if (req.method === 'GET') {
    await getMember(req, res, id);
  } else {
    await updateMember(req, res, id);
  }
});

// GET /api/members/:id — member + recent audit trail for this member
async function getMember(req: VercelRequest, res: VercelResponse, id: string): Promise<void> {
  await requireUser(req);

  const { rows } = await pool.query<MemberRow>('SELECT * FROM members WHERE id = $1', [id]);
  if (!rows.length) throw notFound('Member not found.');

  const audit = await pool.query<AuditRow>(
    `SELECT id, actor_user_id, actor_label, action, entity_type, entity_id,
            before, after, ip, created_at
       FROM audit_log
      WHERE entity_type = 'member' AND entity_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 20`,
    [id],
  );

  const today = manilaToday();
  const settings = await getActiveSettings(pool, today);
  const [attendance, attendanceHistory] = await Promise.all([
    getMemberAttendanceSummary(pool, id, today, settings),
    getMemberAttendanceHistory(pool, id, today, settings),
  ]);
  const member: Member = { ...mapMember(rows[0]), attendance };

  json(res, 200, {
    member,
    audit: audit.rows.map(mapAudit),
    attendanceHistory,
  });
}

// PATCH /api/members/:id — treasurer only. Edits and deactivation/activation.
async function updateMember(req: VercelRequest, res: VercelResponse, id: string): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const result = await withTransaction(async (tx) => {
    const { rows } = await tx.query<MemberRow>(
      'SELECT * FROM members WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (!rows.length) throw notFound('Member not found.');
    const current = rows[0];

    const sets: string[] = [];
    const params: unknown[] = [];
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};

    const change = (column: string, key: string, value: unknown, from: unknown) => {
      if (value === from) return;
      params.push(value);
      // $1 is reserved for the member id in the WHERE clause, so SET params start at $2.
      sets.push(`${column} = $${params.length + 1}`);
      before[key] = from;
      after[key] = value;
    };

    if ('fullName' in body) {
      change('full_name', 'fullName', requireString(body.fullName, 'Full name', 200), current.full_name);
    }
    if ('phone' in body) {
      change('phone', 'phone', optionalPhone(body.phone), current.phone);
    }
    if ('address' in body) {
      change('address', 'address', optionalString(body.address, 'Address', 300), current.address);
    }
    if ('joinedOn' in body) {
      change('joined_on', 'joinedOn', requireDate(body.joinedOn, 'Date joined'), current.joined_on);
    }
    if ('notes' in body) {
      change('notes', 'notes', optionalString(body.notes, 'Notes', 2000), current.notes);
    }
    if ('status' in body) {
      change('status', 'status', requireOneOf(body.status, 'Status', ['active', 'inactive'] as const), current.status);
    }

    if (sets.length === 0) return { member: current, changed: false as const };

    sets.push('updated_at = now()');
    const { rows: updated } = await tx.query<MemberRow>(
      `UPDATE members SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      [id, ...params],
    );

    const statusChanged = 'status' in after;
    const action = statusChanged
      ? after.status === 'inactive'
        ? 'member.deactivate'
        : 'member.reactivate'
      : 'member.update';

    await writeAudit(tx, actor, {
      action,
      entityType: 'member',
      entityId: id,
      before,
      after,
      ip: clientIp(req) ?? forwardedIp(req),
    });

    return { member: updated[0], changed: true as const };
  });

  const today = manilaToday();
  const settings = await getActiveSettings(pool, today);
  const [attendance, attendanceHistory] = await Promise.all([
    getMemberAttendanceSummary(pool, id, today, settings),
    getMemberAttendanceHistory(pool, id, today, settings),
  ]);
  const member: Member = { ...mapMember(result.member), attendance };
  const history: MemberAttendanceHistoryItem[] = attendanceHistory;

  json(res, 200, { member, attendanceHistory: history, changed: result.changed });
}
