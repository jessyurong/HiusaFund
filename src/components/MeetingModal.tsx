import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { manilaToday } from '../../api/_shared/dates';
import { ATTENDANCE_STATUSES, ATTENDANCE_STATUS_LABELS } from '../../api/_shared/attendance';
import type { AttendanceStatus, Meeting, Member } from '../../api/_shared/domain';
import Modal from './Modal';

interface Props {
  meeting?: Meeting;
  members: Member[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

type DraftStatus = AttendanceStatus | '';

export default function MeetingModal({ meeting, members, onClose, onSaved }: Props) {
  const isEdit = Boolean(meeting);
  const originalRecordIds = new Set((meeting?.records ?? []).map((record) => record.memberId));

  const [meetingDate, setMeetingDate] = useState(meeting?.meetingDate ?? manilaToday());
  const [title, setTitle] = useState(meeting?.title ?? 'Monthly meeting');
  const [notes, setNotes] = useState(meeting?.notes ?? '');
  const [statuses, setStatuses] = useState<Record<string, DraftStatus>>(() => {
    const initial: Record<string, DraftStatus> = {};
    for (const record of meeting?.records ?? []) initial[record.memberId] = record.status;
    return initial;
  });
  const [recordNotes] = useState<Record<string, string | null>>(() => {
    const initial: Record<string, string | null> = {};
    for (const record of meeting?.records ?? []) initial[record.memberId] = record.note;
    return initial;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const setAll = (status: DraftStatus) => {
    const next: Record<string, DraftStatus> = { ...statuses };
    for (const member of members) next[member.id] = status;
    setStatuses(next);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);

    const records: Array<{
      memberId: string;
      status: AttendanceStatus | null;
      note?: string | null;
    }> = [];
    const listed = new Set(members.map((member) => member.id));

    for (const member of members) {
      const status = statuses[member.id] ?? '';
      if (status) {
        records.push({ memberId: member.id, status, note: recordNotes[member.id] ?? null });
      } else if (isEdit && originalRecordIds.has(member.id)) {
        records.push({ memberId: member.id, status: null });
      }
    }
    // Keep any original record whose member was not in the loaded list untouched.
    for (const record of meeting?.records ?? []) {
      if (!listed.has(record.memberId)) {
        records.push({ memberId: record.memberId, status: record.status, note: record.note });
      }
    }

    submittingRef.current = true;
    setBusy(true);
    try {
      const data = await api<{ meeting: Meeting }>(
        isEdit && meeting ? `/api/attendance/${meeting.id}` : '/api/attendance',
        {
          method: isEdit ? 'PATCH' : 'POST',
          body: { meetingDate, title, notes, records },
        },
      );
      onSaved(
        isEdit
          ? `Meeting on ${data.meeting.meetingDate} updated.`
          : `Meeting on ${data.meeting.meetingDate} recorded.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the meeting.');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title={isEdit ? 'Edit meeting attendance' : 'Record meeting attendance'} onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}

      <form onSubmit={submit} className="stack">
        <div className="field-row">
          <label className="field">
            <span>Meeting date *</span>
            <input
              type="date"
              value={meetingDate}
              onChange={(e) => setMeetingDate(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>Title</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              placeholder="Monthly meeting"
            />
          </label>
        </div>

        <label className="field">
          <span>Meeting notes</span>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder="Optional agenda or reminders"
          />
        </label>

        <div className="meeting-attendance-head">
          <div>
            <strong>Attendance</strong>
            <p className="muted">Unrecorded members count as absent when evaluating eligibility.</p>
          </div>
          {members.length > 0 ? (
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  if (!busy) setAll('present');
                }}
                aria-disabled={busy}
              >
                Mark all present
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  if (!busy) setAll('');
                }}
                aria-disabled={busy}
              >
                Clear all
              </button>
            </div>
          ) : null}
        </div>

        {members.length === 0 ? (
          <p className="muted">
            No members were loaded. You can still save the meeting details; add members first to
            record attendance.
          </p>
        ) : (
          <ul className="meeting-member-list">
            {members.map((member) => (
              <li key={member.id}>
                <label className="meeting-member-row">
                  <span className="meeting-member-name">
                    <span className="m-no">{member.memberNo}</span>{' '}
                    <span>{member.fullName}</span>
                    {member.status === 'inactive' ? (
                      <span className="pill pill-gray">inactive</span>
                    ) : null}
                  </span>
                  <select
                    value={statuses[member.id] ?? ''}
                    onChange={(e) =>
                      setStatuses((prev) => ({
                        ...prev,
                        [member.id]: e.target.value as DraftStatus,
                      }))
                    }
                    aria-label={`Attendance for ${member.fullName}`}
                  >
                    <option value="">Not recorded</option>
                    {ATTENDANCE_STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {ATTENDANCE_STATUS_LABELS[status]}
                      </option>
                    ))}
                  </select>
                </label>
              </li>
            ))}
          </ul>
        )}

        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy ? 'Saving…' : isEdit ? 'Save changes' : 'Save meeting'}
        </button>
      </form>
    </Modal>
  );
}
