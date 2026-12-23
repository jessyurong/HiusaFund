import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { pool } from '../../_lib/db';
import { handler, json, requireMethod } from '../../_lib/http';
import { mapAudit, type AuditRow } from '../../_lib/mappers';
import { parseLimit, parseOffset } from '../../_lib/validate';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row extends AuditRow {
  total: string;
}

/**
 * GET /api/audit — full audit trail.
 * Readable by both roles: the auditor's whole job is looking, and members'
 * transparency depends on the trail being visible. Writes are treasurer-only
 * everywhere else, so this endpoint performs no mutations.
 */
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  await requireUser(req);

  const limit = parseLimit(req.query.limit, 100, 500);
  const offset = parseOffset(req.query.offset);

  const params: unknown[] = [];
  const where: string[] = [];

  const entityType = typeof req.query.entityType === 'string' ? req.query.entityType.trim() : '';
  if (entityType) {
    params.push(entityType);
    where.push(`entity_type = $${params.length}`);
  }

  const entityId = typeof req.query.entityId === 'string' ? req.query.entityId.trim() : '';
  if (entityId) {
    if (!UUID_RE.test(entityId)) {
      json(res, 200, { entries: [], total: 0, limit, offset });
      return;
    }
    params.push(entityId);
    where.push(`entity_id = $${params.length}`);
  }

  const action = typeof req.query.action === 'string' ? req.query.action.trim() : '';
  if (action) {
    params.push(action);
    where.push(`action = $${params.length}`);
  }

  const filterParams = [...params];
  params.push(limit, offset);

  const { rows } = await pool.query<Row>(
    `SELECT id, actor_user_id, actor_label, action, entity_type, entity_id,
            before, after, ip, created_at,
            COUNT(*) OVER() AS total
       FROM audit_log
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC, id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  let total = rows.length ? Number(rows[0].total) : 0;
  if (!rows.length) {
    // Window count is absent on an empty page (e.g. offset past the last row).
    const countRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::bigint AS count FROM audit_log
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`,
      filterParams,
    );
    total = Number(countRes.rows[0]?.count ?? 0);
  }
  const entries = rows.map(({ total: _total, ...row }) => mapAudit(row));

  json(res, 200, { entries, total, limit, offset });
});
