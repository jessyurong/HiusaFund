import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireRole, requireUser, forwardedIp } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { handler, json, readBody, requireMethod, clientIp } from '../../_lib/http';
import { mapMember, memberSnapshot, type MemberRow } from '../../_lib/mappers';
import {
  optionalPhone,
  optionalString,
  parseLimit,
  requireDate,
  requireString,
} from '../../_lib/validate';
import { getActiveSettings } from '../../_lib/ledger';
import { createCollectibleCharge } from '../../_lib/fees';
import { getMemberAttendanceSummaries } from '../../_lib/attendance';
import { manilaToday } from '../../_shared/dates';
import type { Member } from '../../_shared/domain';

const VALID_STATUSES = ['active', 'inactive'] as const;

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await listMembers(req, res);
  } else {
    await createMember(req, res);
  }
});

// GET /api/members?search=&status=&limit= — any signed-in role (read-only auditor included)
async function listMembers(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);

  const search =
    typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  const statusRaw = typeof req.query.status === 'string' ? req.query.status : '';
  const status = (VALID_STATUSES as readonly string[]).includes(statusRaw) ? statusRaw : '';
  const limit = parseLimit(req.query.limit, 100, 200);

  const params: unknown[] = [];
  const where: string[] = [];

  if (search) {
    const escaped = search.replace(/[\\%_]/g, '\\$&');
    params.push(`%${escaped}%`);
    const p = `$${params.length}`;
    where.push(
      `(full_name ILIKE ${p} ESCAPE '\\' OR member_no ILIKE ${p} ESCAPE '\\' OR COALESCE(phone, '') ILIKE ${p} ESCAPE '\\')`,
    );
  }
  if (status) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }

  params.push(limit);
  const sql = `
    SELECT * FROM members
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY member_no ASC
    LIMIT $${params.length}`;

  const { rows } = await pool.query<MemberRow>(sql, params);
  const today = manilaToday();
  const settings = await getActiveSettings(pool, today);
  const summaries = await getMemberAttendanceSummaries(
    pool,
    rows.map((row) => row.id),
    today,
    settings,
  );
  const members: Member[] = rows.map((row) => ({
    ...mapMember(row),
    attendance: summaries.get(row.id),
  }));
  json(res, 200, { members });
}

// POST /api/members — treasurer, secretary, or super admin
async function createMember(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'secretary', 'super_admin']);
  const body = readBody(req);

  const fullName = requireString(body.fullName, 'Full name', 200);
  const phone = optionalPhone(body.phone);
  const address = optionalString(body.address, 'Address', 300);
  const joinedOn = requireDate(body.joinedOn, 'Date joined', manilaToday());
  const notes = optionalString(body.notes, 'Notes', 2000);

  const member = await withTransaction(async (tx) => {
    const memberNo = await nextNo(tx, 'member_no_seq', 'M');
    const { rows } = await tx.query<MemberRow>(
      `INSERT INTO members (member_no, full_name, phone, address, joined_on, notes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [memberNo, fullName, phone, address, joinedOn, notes],
    );
    const row = rows[0];
    const settings = await getActiveSettings(tx, joinedOn);
    const membershipFeeCentavos = settings ? Number(settings.membership_fee_centavos) : 0;
    if (membershipFeeCentavos > 0) {
      await createCollectibleCharge(tx, {
        memberId: row.id,
        memberNo: row.member_no,
        memberName: row.full_name,
        category: 'membership_fee',
        description: `Membership Fee — ${row.member_no}`,
        amountCentavos: membershipFeeCentavos,
        chargedOn: joinedOn,
        source: 'membership_fee',
        actor,
        ip: clientIp(req) ?? forwardedIp(req),
      });
    }
    await writeAudit(tx, actor, {
      action: 'member.create',
      entityType: 'member',
      entityId: row.id,
      after: memberSnapshot(row),
      ip: clientIp(req) ?? forwardedIp(req),
    });
    return row;
  });

  const today = manilaToday();
  const settings = await getActiveSettings(pool, today);
  const summaries = await getMemberAttendanceSummaries(pool, [member.id], today, settings);
  const saved: Member = { ...mapMember(member), attendance: summaries.get(member.id) };
  json(res, 201, { member: saved });
}
