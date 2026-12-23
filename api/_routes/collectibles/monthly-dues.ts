import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole } from '../../_lib/auth';
import { withTransaction } from '../../_lib/db';
import { badRequest } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { getActiveSettings } from '../../_lib/ledger';
import { createCollectibleCharge } from '../../_lib/fees';
import { manilaToday } from '../../_shared/dates';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'POST');
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const today = manilaToday();
  const rawMonth = typeof body.month === 'string' ? body.month.trim() : '';
  const month = rawMonth || today.slice(0, 7);
  if (!MONTH_RE.test(month)) throw badRequest('Month must be in YYYY-MM format.');

  const ip = clientIp(req) ?? forwardedIp(req);
  const result = await withTransaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(72403)');
    const settings = await getActiveSettings(tx, today);
    if (!settings) throw badRequest('Save settings first before charging monthly dues.');
    const amountCentavos = Number(settings.monthly_dues_centavos);
    if (amountCentavos <= 0) {
      throw badRequest('Set a monthly dues amount in Settings first.');
    }
    const dueDay = Number(settings.monthly_dues_due_day);
    const dueDate = `${month}-${String(dueDay).padStart(2, '0')}`;

    const { rows: members } = await tx.query<{
      id: string;
      member_no: string;
      full_name: string;
    }>(
      `SELECT id, member_no, full_name FROM members
        WHERE status = 'active'
        ORDER BY member_no ASC`,
    );

    const created: Array<{ memberId: string; memberNo: string; collectibleNo: string }> = [];
    let skippedCount = 0;
    for (const member of members) {
      const exists = await tx.query(
        `SELECT 1 FROM collectibles
          WHERE member_id = $1
            AND category = 'monthly_dues'
            AND source = 'monthly_dues'
            AND period_month = $2
            AND voided_at IS NULL`,
        [member.id, month],
      );
      if (exists.rowCount) {
        skippedCount += 1;
        continue;
      }
      const charge = await createCollectibleCharge(tx, {
        memberId: member.id,
        memberNo: member.member_no,
        memberName: member.full_name,
        category: 'monthly_dues',
        description: `Monthly dues for ${month} (due ${dueDate})`,
        amountCentavos,
        chargedOn: today,
        source: 'monthly_dues',
        periodMonth: month,
        actor,
        ip,
      });
      if (charge) {
        created.push({
          memberId: member.id,
          memberNo: member.member_no,
          collectibleNo: charge.collectibleNo,
        });
      }
    }

    return {
      month,
      dueDay,
      dueDate,
      amountCentavos,
      createdCount: created.length,
      skippedCount,
      totalChargedCentavos: created.length * amountCentavos,
      created,
    };
  });

  json(res, 201, result);
});
