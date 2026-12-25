import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { allocatePatronage, type PatronageWeight } from '../api/_shared/patronage';

const weight = (memberNo: string, weightCentavos: number): PatronageWeight => ({
  memberId: `id-${memberNo}`,
  memberNo,
  weightCentavos,
});

describe('patronage batch allocation', () => {
  it('splits the pool proportionally and preserves every centavo', () => {
    const result = allocatePatronage(1000, [weight('M-0001', 100), weight('M-0002', 200), weight('M-0003', 300)]);
    assert.deepEqual(
      result.map((r) => [r.memberNo, r.amountCentavos]),
      [
        ['M-0001', 167],
        ['M-0002', 333],
        ['M-0003', 500],
      ],
    );
    assert.equal(result.reduce((sum, r) => sum + r.amountCentavos, 0), 1000);
    assert.deepEqual(
      result.map((r) => r.basisCentavos),
      [100, 200, 300],
    );
  });

  it('breaks largest-remainder ties by member_no deterministically', () => {
    const entered = [weight('M-0003', 100), weight('M-0001', 100), weight('M-0002', 100)];
    const result = allocatePatronage(100, entered);
    assert.deepEqual(
      result.map((r) => [r.memberNo, r.amountCentavos]),
      [
        ['M-0001', 34],
        ['M-0002', 33],
        ['M-0003', 33],
      ],
    );
  });

  it('omits zero-weight and zero-share members', () => {
    const result = allocatePatronage(2, [
      weight('M-0001', 10),
      weight('M-0002', 0),
      weight('M-0003', 10),
      weight('M-0004', 10),
    ]);
    assert.deepEqual(
      result.map((r) => [r.memberNo, r.amountCentavos]),
      [
        ['M-0001', 1],
        ['M-0003', 1],
      ],
    );
  });

  it('returns nothing when there are no positive weights', () => {
    assert.deepEqual(allocatePatronage(500, []), []);
    assert.deepEqual(allocatePatronage(500, [weight('M-0001', 0)]), []);
  });

  it('handles large centavo amounts exactly', () => {
    const result = allocatePatronage(9_000_000_000, [
      weight('M-0001', 333_333_333),
      weight('M-0002', 666_666_667),
    ]);
    assert.equal(result.reduce((sum, r) => sum + r.amountCentavos, 0), 9_000_000_000);
    assert.equal(result[0].amountCentavos, 2_999_999_997);
    assert.equal(result[1].amountCentavos, 6_000_000_003);
  });

  it('rejects invalid pools and weights', () => {
    assert.throws(() => allocatePatronage(0, [weight('M-0001', 100)]));
    assert.throws(() => allocatePatronage(-100, [weight('M-0001', 100)]));
    assert.throws(() => allocatePatronage(10.5, [weight('M-0001', 100)]));
    assert.throws(() => allocatePatronage(100, [weight('M-0001', -1)]));
    assert.throws(() => allocatePatronage(100, [weight('M-0001', 1.5)]));
  });
});
