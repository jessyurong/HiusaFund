import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AGING_BUCKETS,
  addToAgingBucket,
  bucketForOverdueDays,
  computeAgingBuckets,
  emptyAgingBuckets,
  overdueTotalCentavos,
  sumAgingBuckets,
} from '../api/_shared/reports';
import type { InstallmentState } from '../api/_shared/finance';
import { csvCell, csvLine, csvPesos, toCsv } from '../api/_lib/csv';

test('bucketForOverdueDays maps days past due to the right aging bucket', () => {
  assert.equal(AGING_BUCKETS.length, 5);
  assert.equal(bucketForOverdueDays(Number.NaN), 'current');
  assert.equal(bucketForOverdueDays(-5), 'current');
  assert.equal(bucketForOverdueDays(0), 'current');
  assert.equal(bucketForOverdueDays(1), 'days1to30');
  assert.equal(bucketForOverdueDays(30), 'days1to30');
  assert.equal(bucketForOverdueDays(31), 'days31to60');
  assert.equal(bucketForOverdueDays(60), 'days31to60');
  assert.equal(bucketForOverdueDays(61), 'days61to90');
  assert.equal(bucketForOverdueDays(90), 'days61to90');
  assert.equal(bucketForOverdueDays(91), 'days90plus');
  assert.equal(bucketForOverdueDays(400), 'days90plus');
});

test('addToAgingBucket, sumAgingBuckets and overdueTotalCentavos', () => {
  const buckets = emptyAgingBuckets();
  addToAgingBucket(buckets, 'current', 1000);
  addToAgingBucket(buckets, 'days1to30', 500);
  addToAgingBucket(buckets, 'days31to60', 0);
  addToAgingBucket(buckets, 'days61to90', -10);
  addToAgingBucket(buckets, 'days90plus', 250);

  assert.equal(buckets.currentCentavos, 1000);
  assert.equal(buckets.days1to30Centavos, 500);
  assert.equal(buckets.days31to60Centavos, 0);
  assert.equal(buckets.days61to90Centavos, 0);
  assert.equal(buckets.days90plusCentavos, 250);
  assert.equal(buckets.totalCentavos, 1750);
  assert.equal(overdueTotalCentavos(buckets), 750);

  const totals = sumAgingBuckets([
    buckets,
    { ...emptyAgingBuckets(), currentCentavos: 200, totalCentavos: 200 },
  ]);
  assert.equal(totals.currentCentavos, 1200);
  assert.equal(totals.days1to30Centavos, 500);
  assert.equal(totals.days90plusCentavos, 250);
  assert.equal(totals.totalCentavos, 1950);
  assert.deepEqual(sumAgingBuckets([]), emptyAgingBuckets());
});

test('computeAgingBuckets splits unpaid installments by days past due and grace period', () => {
  // ₱1,000 principal + ₱50 interest split over 2 installments of 52,500c each,
  // due 2026-02-28 and 2026-03-31.
  const schedule: InstallmentState[] = [
    {
      installmentNo: 1,
      dueOn: '2026-02-28',
      principalCentavos: 50000,
      interestCentavos: 2500,
      penaltyCentavos: 0,
      paidPrincipalCentavos: 0,
      paidInterestCentavos: 0,
      paidPenaltyCentavos: 0,
    },
    {
      installmentNo: 2,
      dueOn: '2026-03-31',
      principalCentavos: 50000,
      interestCentavos: 2500,
      penaltyCentavos: 0,
      paidPrincipalCentavos: 0,
      paidInterestCentavos: 0,
      paidPenaltyCentavos: 0,
    },
  ];

  // Before any due date: everything is current.
  let buckets = computeAgingBuckets(schedule, '2026-02-20', 0);
  assert.equal(buckets.currentCentavos, 105000);
  assert.equal(buckets.totalCentavos, 105000);
  assert.equal(overdueTotalCentavos(buckets), 0);

  // First installment 5 days past due (grace 3) → 1–30 bucket; second still current.
  buckets = computeAgingBuckets(schedule, '2026-03-05', 3);
  assert.equal(buckets.days1to30Centavos, 52500);
  assert.equal(buckets.currentCentavos, 52500);
  assert.equal(buckets.totalCentavos, 105000);

  // Same date with a 10-day grace period: nothing is overdue yet.
  buckets = computeAgingBuckets(schedule, '2026-03-05', 10);
  assert.equal(buckets.days1to30Centavos, 0);
  assert.equal(buckets.currentCentavos, 105000);

  // 2026-04-20: installment 1 is 51 days overdue (31–60), installment 2 is 20 days (1–30).
  buckets = computeAgingBuckets(schedule, '2026-04-20', 0);
  assert.equal(buckets.days31to60Centavos, 52500);
  assert.equal(buckets.days1to30Centavos, 52500);
  assert.equal(buckets.currentCentavos, 0);
  assert.equal(buckets.totalCentavos, 105000);
  assert.equal(overdueTotalCentavos(buckets), 105000);

  // Settling the first installment removes it from the buckets.
  const partlyPaid: InstallmentState[] = schedule.map((inst) =>
    inst.installmentNo === 1
      ? {
          ...inst,
          paidPrincipalCentavos: inst.principalCentavos,
          paidInterestCentavos: inst.interestCentavos,
        }
      : inst,
  );
  buckets = computeAgingBuckets(partlyPaid, '2026-04-20', 0);
  assert.equal(buckets.days31to60Centavos, 0);
  assert.equal(buckets.days1to30Centavos, 52500);
  assert.equal(buckets.totalCentavos, 52500);

  // Long overdue installments land in 90+.
  buckets = computeAgingBuckets(schedule, '2026-07-15', 0);
  assert.equal(buckets.days90plusCentavos, 105000);
  assert.equal(buckets.totalCentavos, 105000);
});

test('csvPesos formats integer centavos as plain two-decimal peso text', () => {
  assert.equal(csvPesos(0), '0.00');
  assert.equal(csvPesos(5), '0.05');
  assert.equal(csvPesos(99), '0.99');
  assert.equal(csvPesos(100), '1.00');
  assert.equal(csvPesos(123456), '1234.56');
  assert.equal(csvPesos(-123456), '-1234.56');
  assert.equal(csvPesos(100000000), '1000000.00');
  assert.equal(csvPesos(157500), '1575.00');
});

test('csvCell quotes cells and guards against spreadsheet formula injection', () => {
  assert.equal(csvCell('hello'), 'hello');
  assert.equal(csvCell(''), '');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell(42), '42');
  assert.equal(csvCell(-7), '-7');
  assert.equal(csvCell(Number.NaN), '');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');

  // Formula-looking strings are prefixed with an apostrophe.
  assert.equal(csvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(csvCell('+cmd'), "'+cmd");
  assert.equal(csvCell('@cmd'), "'@cmd");
  assert.equal(csvCell('-hello'), "'-hello");
  // Plain numeric text (like our peso amounts) stays untouched.
  assert.equal(csvCell('-12.34'), '-12.34');
  assert.equal(csvCell('10950.00'), '10950.00');
  // Prefixing happens before quoting, so commas still get quoted.
  assert.equal(csvCell('=HYPERLINK("a","b")'), `"'=HYPERLINK(""a"",""b"")"`);
});

test('csvLine and toCsv produce CRLF lines with a UTF-8 BOM', () => {
  assert.equal(csvLine(['a', 1, null, 'x,y']), 'a,1,,"x,y"\r\n');
  const csv = toCsv([
    ['a', 'b'],
    ['1', 'x,y'],
  ]);
  assert.equal(csv, '\uFEFFa,b\r\n1,"x,y"\r\n');
  assert.equal(toCsv([]), '\uFEFF');
});
