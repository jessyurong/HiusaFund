// Patronage batch allocation — pure, shared by server and tests.

export interface PatronageWeight {
  memberId: string;
  memberNo: string;
  /** Interest paid in the period, in centavos. */
  weightCentavos: number;
}

export interface PatronageAllocation {
  memberId: string;
  memberNo: string;
  basisCentavos: number;
  amountCentavos: number;
}

/**
 * Split a pool across members in proportion to their weight using the
 * largest-remainder method, in integer centavos:
 *   1. Every member gets floor(pool × weight ÷ total weight).
 *   2. Leftover centavos go one each to the largest fractional remainders.
 *   3. Ties break deterministically by member_no, then member_id.
 * Members with zero weight or a zero final share are omitted. When at least
 * one weight is positive, the returned amounts sum exactly to the pool.
 */
export function allocatePatronage(
  poolCentavos: number,
  weights: readonly PatronageWeight[],
): PatronageAllocation[] {
  if (!Number.isSafeInteger(poolCentavos) || poolCentavos <= 0) {
    throw new Error('Pool must be a positive integer centavo amount.');
  }

  const eligible: PatronageWeight[] = [];
  for (const weight of weights) {
    if (!Number.isSafeInteger(weight.weightCentavos) || weight.weightCentavos < 0) {
      throw new Error('Patronage weights must be non-negative integer centavo amounts.');
    }
    if (weight.weightCentavos > 0) eligible.push(weight);
  }
  if (eligible.length === 0) return [];

  const pool = BigInt(poolCentavos);
  const totalWeight = eligible.reduce((sum, w) => sum + BigInt(w.weightCentavos), 0n);

  const shares = eligible.map((weight) => {
    const numerator = pool * BigInt(weight.weightCentavos);
    return {
      ...weight,
      base: numerator / totalWeight,
      remainder: numerator % totalWeight,
    };
  });

  const distributed = shares.reduce((sum, share) => sum + share.base, 0n);
  const leftover = Number(pool - distributed);

  const byRemainder = [...shares].sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    const byNo = a.memberNo.localeCompare(b.memberNo);
    return byNo !== 0 ? byNo : a.memberId.localeCompare(b.memberId);
  });

  // Leftover is always smaller than the number of eligible members, but the
  // modulo keeps this safe if called with an unexpected edge case.
  for (let i = 0; i < leftover; i++) {
    byRemainder[i % byRemainder.length].base += 1n;
  }

  return shares
    .filter((share) => share.base > 0n)
    .sort((a, b) => {
      const byNo = a.memberNo.localeCompare(b.memberNo);
      return byNo !== 0 ? byNo : a.memberId.localeCompare(b.memberId);
    })
    .map((share) => ({
      memberId: share.memberId,
      memberNo: share.memberNo,
      basisCentavos: share.weightCentavos,
      amountCentavos: Number(share.base),
    }));
}
