import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../lib/format';
import { ATTENDANCE_STATUS_LABELS } from '../../api/_shared/attendance';
import { canManageAttendance, type AttendanceRules, type Meeting, type Member } from '../../api/_shared/domain';
import MeetingModal from '../components/MeetingModal';
import Spinner from '../components/Spinner';
import { attendanceStatusClass } from '../components/AttendanceSummaryView';

type ModalState = { mode: 'create' } | { mode: 'edit'; meeting: Meeting } | null;

export default function AttendancePage() {
  const { user } = useAuth();
  const canWrite = canManageAttendance(user?.role);

  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [rules, setRules] = useState<AttendanceRules | null>(null);
  const [loading, setLoading] = useState(true);
  const [membersLoading, setMembersLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const requestSeq = useRef(0);
  const membersSeq = useRef(0);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 4500);
    return () => clearTimeout(t);
  }, [flash]);

  const loadMeetings = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const data = await api<{
        meetings: Meeting[];
        asOfDate: string;
        rules: AttendanceRules;
      }>('/api/attendance?limit=100');
      if (seq !== requestSeq.current) return;
      setMeetings(data.meetings);
      setRules(data.rules);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err instanceof ApiError ? err.message : 'Unable to load meeting attendance. Check your connection and try again.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  const loadMembers = useCallback(async () => {
    const seq = ++membersSeq.current;
    setMembersLoading(true);
    try {
      const data = await api<{ members: Member[] }>('/api/members?limit=200');
      if (seq !== membersSeq.current) return;
      setMembers(data.members);
      setMembersError(null);
    } catch (err) {
      if (seq !== membersSeq.current) return;
      setMembersError(err instanceof ApiError ? err.message : 'Unable to load members. Check your connection and try again.');
    } finally {
      if (seq === membersSeq.current) setMembersLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMeetings();
    void loadMembers();
  }, [loadMeetings, loadMembers]);

  const reloadAll = () => {
    setModal(null);
    void loadMeetings();
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Attendance</h1>
          <p className="page-sub">
            {loading && meetings.length === 0
              ? 'Loading…'
              : error && meetings.length === 0
                ? 'Unable to load attendance'
                : `${meetings.length} meeting${meetings.length === 1 ? '' : 's'} recorded`}
          </p>
        </div>
        {canWrite ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (!membersLoading) setModal({ mode: 'create' });
            }}
            aria-disabled={membersLoading}
          >
            + Record meeting
          </button>
        ) : null}
      </div>

      {flash ? (
        <div className="banner banner-ok" role="status">
          {flash}
        </div>
      ) : null}

      {rules ? (
        <div className="attendance-rule-banner">
          <div>
            <strong>Borrowing requirement</strong>
            <p>
              Attend at least <strong>{rules.requiredCount}</strong> of the last{' '}
              <strong>{rules.windowSize}</strong> meetings. Late arrivals{' '}
              <strong>{rules.lateCounts ? 'count' : 'do not count'}</strong>; excused absences{' '}
              <strong>{rules.excusedCounts ? 'count' : 'do not count'}</strong>. New members need
              to attend their required number of meetings before borrowing; absent members are
              automatically charged the absence penalty.
            </p>
          </div>
          <Link to="/settings" className="btn btn-ghost btn-sm">
            {canWrite ? 'Edit rules' : 'View settings'}
          </Link>
        </div>
      ) : null}

      {error ? (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-disabled={loading}
            onClick={() => {
              if (!loading) void loadMeetings();
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

      {membersError ? (
        <div className="banner banner-error" role="alert">
          <span>Members could not be loaded: {membersError}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-disabled={membersLoading}
            onClick={() => {
              if (!membersLoading) void loadMembers();
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

      {loading && meetings.length === 0 ? (
        <div className="card center" aria-busy="true">
          <Spinner label="Loading meeting attendance…" />
        </div>
      ) : error && meetings.length === 0 ? null : meetings.length === 0 ? (
        <div className="card empty">
          <p>No meetings recorded yet.</p>
          {canWrite ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (!membersLoading) setModal({ mode: 'create' });
              }}
              aria-disabled={membersLoading}
            >
              + Record the first meeting
            </button>
          ) : (
            <p className="muted">Meeting attendance is recorded by the treasurer, secretary, or super admin.</p>
          )}
        </div>
      ) : (
        <>
          {loading ? (
            <p className="loading-note" role="status">
              Refreshing attendance…
            </p>
          ) : null}
          <ul className="meeting-list" aria-busy={loading}>
            {meetings.map((meeting) => (
              <li key={meeting.id} className="card meeting-card">
                <div className="meeting-head">
                  <div>
                    <span className="m-no">{formatDate(meeting.meetingDate)}</span>
                    <h3>{meeting.title}</h3>
                    {meeting.notes ? <p className="m-meta">{meeting.notes}</p> : null}
                  </div>
                  {canWrite ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-disabled={membersLoading}
                      onClick={() => {
                        if (!membersLoading) setModal({ mode: 'edit', meeting });
                      }}
                    >
                      Edit
                    </button>
                  ) : null}
                </div>

                <div className="attendance-counts">
                  <span className="pill pill-green">Present {meeting.presentCount}</span>
                  <span className="pill pill-amber">Late {meeting.lateCount}</span>
                  <span className="pill pill-blue">Excused {meeting.excusedCount}</span>
                  <span className="pill pill-red">Absent {meeting.absentCount}</span>
                </div>

                {meeting.records.length > 0 ? (
                  <div className="chips meeting-records" aria-label="Recorded attendance">
                    {meeting.records.map((record) => (
                      <span
                        key={record.memberId}
                        className={`pill ${attendanceStatusClass(record.status)}`}
                      >
                        {record.memberNo ?? ''} {record.memberName ?? record.memberId} ·{' '}
                        {ATTENDANCE_STATUS_LABELS[record.status]}
                        {record.note ? ` · ${record.note}` : ''}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="muted">No attendance recorded for this meeting yet.</p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {modal ? (
        <MeetingModal
          key={modal.mode === 'edit' ? modal.meeting.id : 'create'}
          meeting={modal.mode === 'edit' ? modal.meeting : undefined}
          members={members}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            setFlash(message);
            reloadAll();
          }}
        />
      ) : null}
    </div>
  );
}
