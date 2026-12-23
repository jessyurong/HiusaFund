import type {
  AttendanceRules,
  AttendanceStatus,
  AttendanceSummary,
  Settings,
} from './domain';

export const ATTENDANCE_STATUSES = ['present', 'late', 'absent', 'excused'] as const;

export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  present: 'Present',
  late: 'Late',
  absent: 'Absent',
  excused: 'Excused',
};

export const DEFAULT_ATTENDANCE_RULES: AttendanceRules = {
  requiredCount: 4,
  windowSize: 5,
  lateCounts: false,
  excusedCounts: false,
};

export interface AttendanceMeetingRef {
  id: string;
  meetingDate: string;
}

export interface AttendanceRecordRef {
  meetingId: string;
  memberId: string;
  status: AttendanceStatus;
}

/** Whether a recorded status counts toward the borrowing attendance threshold. */
export function statusCountsTowardAttendance(
  status: AttendanceStatus,
  rules: Pick<AttendanceRules, 'lateCounts' | 'excusedCounts'>,
): boolean {
  if (status === 'present') return true;
  if (status === 'late') return rules.lateCounts;
  if (status === 'excused') return rules.excusedCounts;
  return false;
}

/**
 * Evaluate a member against the most recent `windowSize` meetings on or before
 * `asOfDate`. Missing attendance rows count as absent (never as qualifying).
 */
export function evaluateAttendanceForMember(input: {
  meetings: readonly AttendanceMeetingRef[];
  records: readonly AttendanceRecordRef[];
  memberId: string;
  rules: AttendanceRules;
  asOfDate: string;
}): AttendanceSummary {
  const { meetings, records, memberId, rules, asOfDate } = input;
  const window = [...meetings]
    .filter((m) => m.meetingDate <= asOfDate)
    .sort((a, b) => b.meetingDate.localeCompare(a.meetingDate) || b.id.localeCompare(a.id))
    .slice(0, rules.windowSize);

  const recordByMeeting = new Map<string, AttendanceStatus>();
  for (const record of records) {
    if (record.memberId !== memberId) continue;
    recordByMeeting.set(record.meetingId, record.status);
  }

  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;
  let excusedCount = 0;

  for (const meeting of window) {
    const status = recordByMeeting.get(meeting.id) ?? 'absent';
    if (status === 'present') presentCount += 1;
    else if (status === 'late') lateCount += 1;
    else if (status === 'excused') excusedCount += 1;
    else absentCount += 1;
  }

  const qualifyingCount =
    presentCount +
    (rules.lateCounts ? lateCount : 0) +
    (rules.excusedCounts ? excusedCount : 0);

  return {
    eligible: qualifyingCount >= rules.requiredCount,
    qualifyingCount,
    requiredCount: rules.requiredCount,
    windowSize: rules.windowSize,
    meetingsConsidered: window.length,
    presentCount,
    lateCount,
    absentCount,
    excusedCount,
    lateCounts: rules.lateCounts,
    excusedCounts: rules.excusedCounts,
  };
}

export function attendanceRulesFromSettings(
  settings: Pick<
    Settings,
    'attendanceRequiredCount' | 'attendanceWindowSize' | 'countLateAsPresent' | 'countExcusedAsPresent'
  > | null | undefined,
): AttendanceRules {
  if (!settings) return { ...DEFAULT_ATTENDANCE_RULES };
  return {
    requiredCount: settings.attendanceRequiredCount,
    windowSize: settings.attendanceWindowSize,
    lateCounts: settings.countLateAsPresent,
    excusedCounts: settings.countExcusedAsPresent,
  };
}
