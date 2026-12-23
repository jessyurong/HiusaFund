import type { Queryable } from './db';
import { nextNo } from './codes';
import { getActiveSettings, postJournalEntry } from './ledger';
import { writeAudit, type Actor } from './audit';
import {
  COLLECTIBLE_CATEGORY_ACCOUNTS,
  type IncomeCategory,
} from '../_shared/accounts';
import type { CollectibleSource } from '../_shared/domain';

export interface AutoChargeInput {
  memberId: string;
  memberNo: string;
  memberName: string;
  category: IncomeCategory;
  description: string;
  amountCentavos: number;
  chargedOn: string;
  source: CollectibleSource;
  periodMonth?: string | null;
  sourceRef?: string | null;
  actor: Actor;
  ip?: string | null;
}

export interface CreatedCollectible {
  id: string;
  collectibleNo: string;
  amountCentavos: number;
}

/** Create a collectible receivable and its balanced journal entry inside a transaction. */
export async function createCollectibleCharge(
  db: Queryable,
  input: AutoChargeInput,
): Promise<CreatedCollectible | null> {
  if (input.amountCentavos <= 0) return null;

  const incomeAccount = COLLECTIBLE_CATEGORY_ACCOUNTS[input.category];
  const collectibleNo = await nextNo(db, 'collectible_no_seq', 'COL');
  const journalEntryId = await postJournalEntry(db, {
    entryType: 'collectible_charge',
    occurredOn: input.chargedOn,
    memo: `Collectible ${collectibleNo} (${input.source}) - ${input.description} - ${input.memberName}`,
    referenceType: 'collectible',
    createdBy: input.actor.id,
    lines: [
      { account: 'COLLECTIBLES', debitCentavos: input.amountCentavos, creditCentavos: 0 },
      { account: incomeAccount, debitCentavos: 0, creditCentavos: input.amountCentavos },
    ],
  });

  const { rows } = await db.query<{ id: string; collectible_no: string }>(
    `INSERT INTO collectibles (
       collectible_no, member_id, category, description, amount_centavos, charged_on,
       journal_entry_id, created_by, source, period_month, source_ref
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id, collectible_no`,
    [
      collectibleNo,
      input.memberId,
      input.category,
      input.description,
      input.amountCentavos,
      input.chargedOn,
      journalEntryId,
      input.actor.id,
      input.source,
      input.periodMonth ?? null,
      input.sourceRef ?? null,
    ],
  );
  const created = rows[0];
  await db.query('UPDATE journal_entries SET reference_id = $1 WHERE id = $2', [
    created.id,
    journalEntryId,
  ]);

  await writeAudit(db, input.actor, {
    action: 'collectible.create',
    entityType: 'collectible',
    entityId: created.id,
    after: {
      collectibleNo: created.collectible_no,
      memberNo: input.memberNo,
      memberName: input.memberName,
      category: input.category,
      description: input.description,
      amountCentavos: input.amountCentavos,
      chargedOn: input.chargedOn,
      source: input.source,
      periodMonth: input.periodMonth ?? null,
      sourceRef: input.sourceRef ?? null,
    },
    ip: input.ip ?? null,
  });

  return {
    id: created.id,
    collectibleNo: created.collectible_no,
    amountCentavos: input.amountCentavos,
  };
}

/** Charge the configured absence penalty for one member/meeting once. */
export async function chargeAbsencePenalty(
  db: Queryable,
  input: {
    meetingId: string;
    meetingDate: string;
    memberId: string;
    memberNo: string;
    memberName: string;
    actor: Actor;
    ip?: string | null;
  },
): Promise<CreatedCollectible | null> {
  const settings = await getActiveSettings(db, input.meetingDate);
  if (!settings) return null;
  const amountCentavos = Number(settings.absence_penalty_centavos);
  if (amountCentavos <= 0) return null;

  const existing = await db.query(
    `SELECT 1 FROM collectibles
      WHERE member_id = $1
        AND category = 'absence_penalty'
        AND source = 'absence_penalty'
        AND source_ref = $2
        AND voided_at IS NULL`,
    [input.memberId, input.meetingId],
  );
  if (existing.rowCount) return null;

  return createCollectibleCharge(db, {
    memberId: input.memberId,
    memberNo: input.memberNo,
    memberName: input.memberName,
    category: 'absence_penalty',
    description: `Absence penalty — meeting ${input.meetingDate}`,
    amountCentavos,
    chargedOn: input.meetingDate,
    source: 'absence_penalty',
    sourceRef: input.meetingId,
    actor: input.actor,
    ip: input.ip,
  });
}

/** Void an unpaid auto absence-penalty collectible when attendance is corrected. */
export async function voidAbsencePenaltyForMeeting(
  db: Queryable,
  input: {
    meetingId: string;
    memberId: string;
    occurredOn: string;
    actor: Actor;
    ip?: string | null;
  },
): Promise<boolean> {
  const { rows } = await db.query<{
    id: string;
    collectible_no: string;
    category: IncomeCategory;
    amount_centavos: number;
    voided_at: Date | string | null;
  }>(
    `SELECT id, collectible_no, category, amount_centavos, voided_at
       FROM collectibles
      WHERE member_id = $1
        AND category = 'absence_penalty'
        AND source = 'absence_penalty'
        AND source_ref = $2
        AND voided_at IS NULL
      FOR UPDATE`,
    [input.memberId, input.meetingId],
  );
  if (!rows.length) return false;
  const row = rows[0];

  const paid = await db.query<{ total: number }>(
    `SELECT COALESCE(SUM(amount_centavos), 0)::bigint AS total
       FROM collectible_payments
      WHERE collectible_id = $1 AND voided_at IS NULL`,
    [row.id],
  );
  if (Number(paid.rows[0]?.total ?? 0) > 0) return false;

  const amountCentavos = Number(row.amount_centavos);
  const incomeAccount = COLLECTIBLE_CATEGORY_ACCOUNTS[row.category];
  const journalEntryId = await postJournalEntry(db, {
    entryType: 'void_reversal',
    occurredOn: input.occurredOn,
    memo: `Void absence penalty ${row.collectible_no} (attendance corrected)`,
    referenceType: 'collectible',
    referenceId: row.id,
    createdBy: input.actor.id,
    lines: [
      { account: incomeAccount, debitCentavos: amountCentavos, creditCentavos: 0 },
      { account: 'COLLECTIBLES', debitCentavos: 0, creditCentavos: amountCentavos },
    ],
  });

  await db.query(
    `UPDATE collectibles
        SET voided_at = now(), voided_by = $1, void_reason = $2
      WHERE id = $3`,
    [input.actor.id, 'Attendance corrected', row.id],
  );

  await writeAudit(db, input.actor, {
    action: 'collectible.void',
    entityType: 'collectible',
    entityId: row.id,
    before: {
      collectibleNo: row.collectible_no,
      category: row.category,
      amountCentavos,
      source: 'absence_penalty',
    },
    after: {
      voided: true,
      voidReason: 'Attendance corrected',
      reversalJournalEntryId: journalEntryId,
      memberId: input.memberId,
      meetingId: input.meetingId,
    },
    ip: input.ip ?? null,
  });
  return true;
}
