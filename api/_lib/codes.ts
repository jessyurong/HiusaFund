import type { Queryable } from './db';

/**
 * Next human-readable code from a Postgres sequence, e.g. nextNo(sql, 'member_no_seq', 'M')
 * → "M-0001". Sequences are race-safe across concurrent serverless invocations.
 */
export async function nextNo(
  db: Queryable,
  sequence: string,
  prefix: string,
  width = 4,
): Promise<string> {
  const { rows } = await db.query<{ n: string }>('SELECT nextval($1) AS n', [sequence]);
  const n = Number(rows[0].n);
  if (!Number.isFinite(n)) throw new Error(`Bad sequence value for ${sequence}`);
  return `${prefix}-${String(n).padStart(width, '0')}`;
}
