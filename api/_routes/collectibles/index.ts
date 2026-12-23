import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { pool, withTransaction } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { extractIdempotencyKey, postJournalEntry } from '../../_lib/ledger';
import {
  parseLimit,
  requireCentavos,
  requireDate,
  requireOneOf,
  requireString,
} from '../../_lib/validate';
import { manilaToday } from '../../_shared/dates';
import {
  COLLECTIBLE_CATEGORY_ACCOUNTS,
  COLLECTIBLE_CATEGORY_VALUES,
  incomeCategoryLabel,
  type CollectibleCategory,
  type IncomeCategory,
} from '../../_shared/accounts';
import type { Collectible, CollectibleStatus } from '../../_shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CollectibleRow {
  id: string;
  collectible_no: string;
  member_id: string;
  member_no: string;
  member_name: string;
  category: IncomeCategory;
  description: string;
  amount_centavos: number;
  paid_centavos: number;
  charged_on: string;
  source: Collectible['source'];
  period_month: string | null;
  journal_entry_id: string;
  created_by: string;
  created_by_name: string;
  voided_at: Date | string | null;
  void_reason: string | null;
  created_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function collectibleStatus(amountCentavos: number, paidCentavos: number): CollectibleStatus {
  if (paidCentavos >= amountCentavos) return 'paid';
  return paidCentavos > 0 ? 'partial' : 'open';
}

function mapCollectible(row: CollectibleRow): Collectible {
  const amountCentavos = Number(row.amount_centavos);
  const paidCentavos = Number(row.paid_centavos);
  return {
    id: row.id,
    collectibleNo: row.collectible_no,
    memberId: row.member_id,
    memberNo: row.member_no,
    memberName: row.member_name,
    category: row.category,
    description: row.description,
    amountCentavos,
    paidCentavos,
    balanceCentavos: Math.max(0, amountCentavos - paidCentavos),
    status: collectibleStatus(amountCentavos, paidCentavos),
    chargedOn: row.charged_on,
    source: row.source ?? 'manual',
    periodMonth: row.period_month ?? null,
    journalEntryId: row.journal_entry_id,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    voidedAt: row.voided_at ? toIso(row.voided_at) : null,
    voidReason: row.void_reason,
    createdAt: toIso(row.created_at),
  };
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');
  if (req.method === 'GET') {
    await listCollectibles(req, res);
  } else {
    await createCollectible(req, res);
  }
});

// GET /api/collectibles — both roles. Amounts owed to the fund by members.
async function listCollectibles(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);
  const limit = parseLimit(req.query.limit, 100, 200);
  const { rows } = await pool.query<CollectibleRow>(
    `SELECT c.id, c.collectible_no, c.member_id, m.member_no, m.full_name AS member_name,
            c.category, c.description, c.amount_centavos,
            COALESCE(SUM(cp.amount_centavos) FILTER (WHERE cp.voided_at IS NULL), 0)::bigint
              AS paid_centavos,
            c.charged_on, c.source, c.period_month, c.journal_entry_id, c.created_by,
            u.display_name AS created_by_name, c.voided_at, c.void_reason, c.created_at
       FROM collectibles c
       JOIN members m ON m.id = c.member_id
       JOIN users u ON u.id = c.created_by
       LEFT JOIN collectible_payments cp ON cp.collectible_id = c.id
      WHERE c.voided_at IS NULL
      GROUP BY c.id, m.member_no, m.full_name, u.display_name
      ORDER BY c.charged_on DESC, c.created_at DESC
      LIMIT $1`,
    [limit],
  );
  const collectibles = rows.map(mapCollectible);
  const summary = {
    outstandingCentavos: collectibles.reduce((sum, c) => sum + c.balanceCentavos, 0),
    collectibleCount: collectibles.length,
    openCount: collectibles.filter((c) => c.status !== 'paid').length,
  };
  json(res, 200, { collectibles, summary });
}

// POST /api/collectibles — treasurer only. Dr COLLECTIBLES / Cr <income account>.
async function createCollectible(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const memberId = typeof body.memberId === 'string' ? body.memberId.trim() : '';
  if (!UUID_RE.test(memberId)) throw badRequest('Select a valid member.');

  const category = requireOneOf(
    body.category,
    'Category',
    COLLECTIBLE_CATEGORY_VALUES,
  ) as CollectibleCategory;
  const description = requireString(body.description, 'Description', 300);
  const amountCentavos = requireCentavos(body.amountPesos ?? body.amount, 'Amount');
  const chargedOn = requireDate(body.chargedOn, 'Date charged', manilaToday());
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let collectible: Collectible;
  try {
    collectible = await withTransaction(async (tx) => {
      if (idempotencyKey) {
        const dup = await tx.query('SELECT 1 FROM collectibles WHERE idempotency_key = $1', [
          idempotencyKey,
        ]);
        if (dup.rowCount) {
          throw conflict('Duplicate submission detected. This collectible was already recorded.');
        }
      }

      const memberRes = await tx.query<{ id: string; member_no: string; full_name: string }>(
        'SELECT id, member_no, full_name FROM members WHERE id = $1',
        [memberId],
      );
      if (!memberRes.rows.length) throw notFound('Member not found.');
      const member = memberRes.rows[0];

      const categoryLabel = incomeCategoryLabel(category);
      const incomeAccount = COLLECTIBLE_CATEGORY_ACCOUNTS[category];
      const collectibleNo = await nextNo(tx, 'collectible_no_seq', 'COL');
      const journalEntryId = await postJournalEntry(tx, {
        entryType: 'collectible_charge',
        occurredOn: chargedOn,
        memo: `Collectible ${collectibleNo} (${categoryLabel}) - ${description} - ${member.full_name}`,
        referenceType: 'collectible',
        createdBy: actor.id,
        lines: [
          { account: 'COLLECTIBLES', debitCentavos: amountCentavos, creditCentavos: 0 },
          { account: incomeAccount, debitCentavos: 0, creditCentavos: amountCentavos },
        ],
      });

      const { rows } = await tx.query<Omit<CollectibleRow, 'paid_centavos'> & { paid_centavos: number }>(
        `INSERT INTO collectibles (
           collectible_no, member_id, category, description, amount_centavos, charged_on,
           journal_entry_id, created_by, idempotency_key, source
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'manual')
         RETURNING id, collectible_no, member_id, category, description, amount_centavos,
                   charged_on, source, period_month, journal_entry_id, created_by, voided_at, void_reason, created_at,
                   0::bigint AS paid_centavos, $10::text AS member_no, $11::text AS member_name,
                   $12::text AS created_by_name`,
        [
          collectibleNo,
          memberId,
          category,
          description,
          amountCentavos,
          chargedOn,
          journalEntryId,
          actor.id,
          idempotencyKey,
          member.member_no,
          member.full_name,
          actor.displayName,
        ],
      );
      const created = rows[0];

      await tx.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
        created.id,
        journalEntryId,
      ]);

      await writeAudit(tx, actor, {
        action: 'collectible.create',
        entityType: 'collectible',
        entityId: created.id,
        after: {
          collectibleNo,
          memberNo: member.member_no,
          memberName: member.full_name,
          category,
          description,
          amountCentavos,
          chargedOn,
          source: 'manual',
        },
        ip: clientIp(req) ?? forwardedIp(req),
      });

      return mapCollectible(created);
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This collectible was already recorded.');
    }
    throw err;
  }

  json(res, 201, { collectible });
}
