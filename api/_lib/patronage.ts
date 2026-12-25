// Server-side patronage batch calculations shared by preview and create routes.
import type { Queryable } from './db';
import { badRequest } from './errors';
import { getAvailableFundsCentavos } from './ledger';
import { getFinancialStatements } from './reports';
import { allocatePatronage } from '../_shared/patronage';
import type { PatronageBatchPreview, PatronageBatchPreviewRow } from '../_shared/domain';

export interface PatronageBasisRow {
  memberId: string;
  memberNo: string;
  memberName: string;
  basisCentavos: number;
}

/**
 * Interest paid per member from non-voided loan payments received inside the
 * period. Voided payments and payments on voided loans are excluded.
 */
export async function loadPatronageBasis(
  db: Queryable,
  periodStart: string,
  periodEnd: string,
): Promise<PatronageBasisRow[]> {
  const { rows } = await db.query<{
    id: string;
    member_no: string;
    full_name: string;
    basis_centavos: number;
  }>(
    `SELECT m.id, m.member_no, m.full_name,
            COALESCE(SUM(COALESCE((p.allocation->>'interest')::bigint, 0)), 0)::bigint AS basis_centavos
       FROM payments p
       JOIN loans l ON l.id = p.loan_id
       JOIN members m ON m.id = p.member_id
      WHERE p.voided_at IS NULL
        AND l.voided_at IS NULL
        AND p.received_on BETWEEN $1 AND $2
      GROUP BY m.id, m.member_no, m.full_name
     HAVING COALESCE(SUM(COALESCE((p.allocation->>'interest')::bigint, 0)), 0) > 0
      ORDER BY m.member_no ASC, m.id ASC`,
    [periodStart, periodEnd],
  );
  return rows.map((row) => ({
    memberId: row.id,
    memberNo: row.member_no,
    memberName: row.full_name,
    basisCentavos: Number(row.basis_centavos),
  }));
}

/** Batch number of an existing batch whose period overlaps [periodStart, periodEnd]. */
export async function findOverlappingBatch(
  db: Queryable,
  periodStart: string,
  periodEnd: string,
): Promise<string | null> {
  const { rows } = await db.query<{ batch_no: string }>(
    `SELECT batch_no
       FROM patronage_batches
      WHERE period_start <= $2
        AND period_end >= $1
      ORDER BY created_at DESC
      LIMIT 1`,
    [periodStart, periodEnd],
  );
  return rows[0]?.batch_no ?? null;
}

export async function computePatronagePreview(
  db: Queryable,
  periodStart: string,
  periodEnd: string,
  poolCentavos: number,
): Promise<PatronageBatchPreview> {
  const [basis, availableCashCentavos, statements, overlappingBatchNo] = await Promise.all([
    loadPatronageBasis(db, periodStart, periodEnd),
    getAvailableFundsCentavos(db),
    getFinancialStatements(db, { from: periodStart, to: periodEnd }),
    findOverlappingBatch(db, periodStart, periodEnd),
  ]);

  if (basis.length === 0) {
    throw badRequest(
      'No interest payments were recorded in this period, so there is no patronage basis to distribute.',
    );
  }

  const allocations = allocatePatronage(
    poolCentavos,
    basis.map((row) => ({
      memberId: row.memberId,
      memberNo: row.memberNo,
      weightCentavos: row.basisCentavos,
    })),
  );
  const byMember = new Map(basis.map((row) => [row.memberId, row]));

  const rows: PatronageBatchPreviewRow[] = allocations.map((allocation) => {
    const member = byMember.get(allocation.memberId);
    return {
      memberId: allocation.memberId,
      memberNo: allocation.memberNo,
      memberName: member?.memberName ?? '',
      basisCentavos: allocation.basisCentavos,
      amountCentavos: allocation.amountCentavos,
    };
  });

  // A member can appear in basis but receive zero only when the pool is tiny;
  // keep totalBasis as the basis of everyone who earned interest that period.
  const totalBasisCentavos = basis.reduce((sum, row) => sum + row.basisCentavos, 0);

  return {
    periodStart,
    periodEnd,
    poolCentavos,
    totalBasisCentavos,
    rows,
    availableCashCentavos,
    surplusBeforePatronageCentavos: statements.surplusBeforePatronageCentavos,
    overlappingBatchNo,
  };
}
