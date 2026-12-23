import type { AttendanceStatus, AttendanceSummary } from '../../api/_shared/domain';

export function attendanceStatusClass(status: AttendanceStatus | null): string {
  if (status === 'present') return 'pill-green';
  if (status === 'late') return 'pill-amber';
  if (status === 'excused') return 'pill-blue';
  if (status === 'absent') return 'pill-red';
  return 'pill-gray';
}

export function AttendancePill({ summary }: { summary?: AttendanceSummary | null }) {
  if (!summary) return <span className="pill pill-gray">Attendance unavailable</span>;
  return (
    <span className={`pill ${summary.eligible ? 'pill-green' : 'pill-red'}`}>
      {summary.eligible ? 'Eligible to borrow' : 'Not eligible to borrow'}
    </span>
  );
}

export function AttendanceCount({ summary }: { summary?: AttendanceSummary | null }) {
  if (!summary) return <span className="muted">No attendance summary</span>;
  return (
    <span className="muted">
      {summary.newMemberRequirement ? (
        <>
          New member: attended {summary.newMemberRequirement.qualifyingCount} of{' '}
          {summary.newMemberRequirement.meetingsConsidered} meeting
          {summary.newMemberRequirement.meetingsConsidered === 1 ? '' : 's'} since joining (needs{' '}
          {summary.newMemberRequirement.requiredCount})
        </>
      ) : (
        <>
          {summary.qualifyingCount} of the last {summary.windowSize} meetings count toward
          attendance (needs {summary.requiredCount})
        </>
      )}
    </span>
  );
}

/** Raw attendance counts plus how late/excused records were treated. */
export function AttendanceBreakdown({ summary }: { summary: AttendanceSummary }) {
  return (
    <div className="attendance-box">
      <div className="attendance-head">
        <strong>Attendance</strong>
        <AttendancePill summary={summary} />
      </div>
      <AttendanceCount summary={summary} />
      <div className="attendance-counts">
        <span className="pill pill-green">Present {summary.presentCount}</span>
        <span className={`pill ${summary.lateCounts ? 'pill-green' : 'pill-amber'}`}>
          Late {summary.lateCount} · {summary.lateCounts ? 'counts' : 'not counted'}
        </span>
        <span className={`pill ${summary.excusedCounts ? 'pill-green' : 'pill-blue'}`}>
          Excused {summary.excusedCount} · {summary.excusedCounts ? 'counts' : 'not counted'}
        </span>
        <span className="pill pill-red">Absent {summary.absentCount}</span>
      </div>
      <p className="attendance-meta">
        Based on {summary.meetingsConsidered} recorded meeting
        {summary.meetingsConsidered === 1 ? '' : 's'} in the last {summary.windowSize}. Missing
        attendance is treated as absent.
      </p>
    </div>
  );
}
