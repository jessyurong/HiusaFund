import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTENDANCE_STATUSES,
  DEFAULT_ATTENDANCE_RULES,
  attendanceRulesFromSettings,
  evaluateAttendanceForMember,
  statusCountsTowardAttendance,
} from '../api/_shared/attendance';
import type { AttendanceRules, AttendanceStatus } from '../api/_shared/domain';

const meetings = [
  { id: '00000000-0000-0000-0000-000000000001', meetingDate: '2026-01-10' },
  { id: '00000000-0000-0000-0000-000000000002', meetingDate: '2026-02-10' },
  { id: '00000000-0000-0000-0000-000000000003', meetingDate: '2026-03-10' },
  { id: '00000000-0000-0000-0000-000000000004', meetingDate: '2026-04-10' },
  { id: '00000000-0000-0000-0000-000000000005', meetingDate: '2026-05-10' },
  { id: '00000000-0000-0000-0000-000000000006', meetingDate: '2026-06-10' },
];

const MEMBER = '11111111-1111-1111-1111-111111111111';

function record(meetingIndex: number, status: AttendanceStatus) {
  return { meetingId: meetings[meetingIndex].id, memberId: MEMBER, status };
}

const defaultRules: AttendanceRules = { ...DEFAULT_ATTENDANCE_RULES };

describe('attendance status rules', () => {
  it('defines the four expected statuses and defaults to 4 of 5', () => {
    assert.deepEqual(ATTENDANCE_STATUSES, ['present', 'late', 'absent', 'excused']);
    assert.deepEqual(DEFAULT_ATTENDANCE_RULES, {
      requiredCount: 4,
      windowSize: 5,
      lateCounts: false,
      excusedCounts: false,
    });
  });

  it('counts present always, absent never, and late/excused only when enabled', () => {
    assert.equal(statusCountsTowardAttendance('present', { lateCounts: false, excusedCounts: false }), true);
    assert.equal(statusCountsTowardAttendance('absent', { lateCounts: true, excusedCounts: true }), false);
    assert.equal(statusCountsTowardAttendance('late', { lateCounts: false, excusedCounts: false }), false);
    assert.equal(statusCountsTowardAttendance('late', { lateCounts: true, excusedCounts: false }), true);
    assert.equal(statusCountsTowardAttendance('excused', { lateCounts: false, excusedCounts: false }), false);
    assert.equal(statusCountsTowardAttendance('excused', { lateCounts: false, excusedCounts: true }), true);
  });
});

describe('evaluateAttendanceForMember', () => {
  it('uses only the most recent 5 meetings on or before the as-of date', () => {
    const records = [
      record(0, 'absent'), // January: outside the window once June is included
      record(1, 'present'),
      record(2, 'present'),
      record(3, 'present'),
      record(4, 'absent'),
      record(5, 'present'),
    ];
    const june = evaluateAttendanceForMember({
      meetings,
      records,
      memberId: MEMBER,
      rules: defaultRules,
      asOfDate: '2026-06-10',
    });
    assert.equal(june.windowSize, 5);
    assert.equal(june.meetingsConsidered, 5);
    assert.equal(june.presentCount, 4);
    assert.equal(june.absentCount, 1);
    assert.equal(june.qualifyingCount, 4);
    assert.equal(june.eligible, true);

    // As of May, the June attendance is in the future and must not count.
    const may = evaluateAttendanceForMember({
      meetings,
      records,
      memberId: MEMBER,
      rules: defaultRules,
      asOfDate: '2026-05-10',
    });
    assert.equal(may.presentCount, 3);
    assert.equal(may.absentCount, 2);
    assert.equal(may.qualifyingCount, 3);
    assert.equal(may.eligible, false);
  });

  it('counts missing attendance for a meeting as absent', () => {
    const summary = evaluateAttendanceForMember({
      meetings: meetings.slice(0, 5),
      records: [record(0, 'present'), record(1, 'present'), record(2, 'present')],
      memberId: MEMBER,
      rules: defaultRules,
      asOfDate: '2026-05-10',
    });
    assert.equal(summary.meetingsConsidered, 5);
    assert.equal(summary.presentCount, 3);
    assert.equal(summary.absentCount, 2);
    assert.equal(summary.qualifyingCount, 3);
    assert.equal(summary.eligible, false);
  });

  it('marks a member eligible with attendance in 4 of the last 5 meetings', () => {
    const summary = evaluateAttendanceForMember({
      meetings,
      records: [
        record(0, 'present'),
        record(1, 'present'),
        record(2, 'absent'),
        record(3, 'present'),
        record(4, 'present'),
        record(5, 'present'),
      ],
      memberId: MEMBER,
      rules: defaultRules,
      asOfDate: '2026-06-10',
    });
    assert.equal(summary.presentCount, 4);
    assert.equal(summary.absentCount, 1);
    assert.equal(summary.qualifyingCount, 4);
    assert.equal(summary.eligible, true);
  });

  it('does not count late or excused attendance by default', () => {
    const base = evaluateAttendanceForMember({
      meetings,
      records: [
        record(0, 'present'),
        record(1, 'present'),
        record(2, 'present'),
        record(3, 'late'),
        record(4, 'excused'),
      ],
      memberId: MEMBER,
      rules: defaultRules,
      asOfDate: '2026-05-10',
    });
    assert.equal(base.presentCount, 3);
    assert.equal(base.lateCount, 1);
    assert.equal(base.excusedCount, 1);
    assert.equal(base.qualifyingCount, 3);
    assert.equal(base.eligible, false);
  });

  it('counts late and excused attendance when settings enable them', () => {
    const records = [
      record(0, 'present'),
      record(1, 'present'),
      record(2, 'present'),
      record(3, 'late'),
      record(4, 'excused'),
    ];
    const lateOnly = evaluateAttendanceForMember({
      meetings,
      records,
      memberId: MEMBER,
      rules: { requiredCount: 4, windowSize: 5, lateCounts: true, excusedCounts: false },
      asOfDate: '2026-05-10',
    });
    assert.equal(lateOnly.qualifyingCount, 4);
    assert.equal(lateOnly.eligible, true);

    const excusedOnly = evaluateAttendanceForMember({
      meetings,
      records,
      memberId: MEMBER,
      rules: { requiredCount: 4, windowSize: 5, lateCounts: false, excusedCounts: true },
      asOfDate: '2026-05-10',
    });
    assert.equal(excusedOnly.qualifyingCount, 4);
    assert.equal(excusedOnly.eligible, true);
  });

  it('requires the threshold even when fewer meetings have been held than the window', () => {
    const onlyThree = evaluateAttendanceForMember({
      meetings,
      records: [record(0, 'present'), record(1, 'present'), record(2, 'present')],
      memberId: MEMBER,
      rules: defaultRules,
      asOfDate: '2026-03-10',
    });
    assert.equal(onlyThree.meetingsConsidered, 3);
    assert.equal(onlyThree.presentCount, 3);
    assert.equal(onlyThree.eligible, false);

    const twoOfTwo = evaluateAttendanceForMember({
      meetings,
      records: [record(0, 'present'), record(1, 'present')],
      memberId: MEMBER,
      rules: { requiredCount: 2, windowSize: 5, lateCounts: false, excusedCounts: false },
      asOfDate: '2026-02-10',
    });
    assert.equal(twoOfTwo.meetingsConsidered, 2);
    assert.equal(twoOfTwo.qualifyingCount, 2);
    assert.equal(twoOfTwo.eligible, true);
  });

  it('ignores other members’ records and supports adjustable windows', () => {
    const summary = evaluateAttendanceForMember({
      meetings,
      records: [
        { meetingId: meetings[5].id, memberId: '22222222-2222-2222-2222-222222222222', status: 'absent' },
        record(5, 'present'),
        record(4, 'present'),
      ],
      memberId: MEMBER,
      rules: { requiredCount: 2, windowSize: 3, lateCounts: true, excusedCounts: true },
      asOfDate: '2026-06-10',
    });
    assert.equal(summary.windowSize, 3);
    assert.equal(summary.meetingsConsidered, 3);
    assert.equal(summary.presentCount, 2);
    assert.equal(summary.absentCount, 1);
    assert.equal(summary.eligible, true);
  });
});

describe('attendanceRulesFromSettings', () => {
  it('falls back to default rules when settings are missing', () => {
    assert.deepEqual(attendanceRulesFromSettings(null), DEFAULT_ATTENDANCE_RULES);
    assert.deepEqual(attendanceRulesFromSettings(undefined), DEFAULT_ATTENDANCE_RULES);
  });

  it('maps editable settings fields to attendance rules', () => {
    assert.deepEqual(
      attendanceRulesFromSettings({
        attendanceRequiredCount: 3,
        attendanceWindowSize: 6,
        countLateAsPresent: true,
        countExcusedAsPresent: false,
      }),
      { requiredCount: 3, windowSize: 6, lateCounts: true, excusedCounts: false },
    );
  });
});
