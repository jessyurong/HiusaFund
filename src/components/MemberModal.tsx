import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { manilaToday } from '../../api/_shared/dates';
import { ATTENDANCE_STATUS_LABELS } from '../../api/_shared/attendance';
import { actionLabel, actionTone, formatDate, formatDateTime } from '../lib/format';
import {
  canManageMembers,
  type AuditEntry,
  Member,
  MemberAttendanceHistoryItem,
} from '../../api/_shared/domain';
import Modal from './Modal';
import Spinner from './Spinner';
import { AttendanceBreakdown, attendanceStatusClass } from './AttendanceSummaryView';

interface Props {
  mode: 'create' | 'edit' | 'view';
  member?: Member;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export default function MemberModal({ mode, member, onClose, onSaved }: Props) {
  const { user } = useAuth();
  const canWrite = canManageMembers(user?.role) && mode !== 'view';

  const [fullName, setFullName] = useState(member?.fullName ?? '');
  const [phone, setPhone] = useState(member?.phone ?? '');
  const [address, setAddress] = useState(member?.address ?? '');
  const [joinedOn, setJoinedOn] = useState(member?.joinedOn ?? manilaToday());
  const [notes, setNotes] = useState(member?.notes ?? '');
  const [status, setStatus] = useState<Member['status']>(member?.status ?? 'active');

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<'deactivate' | 'reactivate' | null>(null);
  const submittingRef = useRef(false);

  const [detail, setDetail] = useState<{
    member: Member;
    audit: AuditEntry[];
    attendanceHistory: MemberAttendanceHistoryItem[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailReload, setDetailReload] = useState(0);

  // Load the full record + its audit trail when editing/viewing an existing member.
  useEffect(() => {
    if (!member?.id) return;
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    api<{
      member: Member;
      audit: AuditEntry[];
      attendanceHistory: MemberAttendanceHistoryItem[];
    }>(`/api/members/${member.id}`)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        setStatus(data.member.status);
      })
      .catch((err) => {
        if (cancelled) return;
        setDetailError(
          err instanceof ApiError ? err.message : 'Could not load the full member record.',
        );
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [member?.id, detailReload]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    submittingRef.current = true;
    setBusy(true);
    try {
      if (mode === 'create') {
        await api('/api/members', {
          method: 'POST',
          body: { fullName, phone, address, joinedOn, notes },
        });
        onSaved(`${fullName} added to the member list.`);
      } else if (member) {
        await api(`/api/members/${member.id}`, {
          method: 'PATCH',
          body: { fullName, phone, address, joinedOn, notes },
        });
        onSaved(`${fullName} updated.`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Please try again.');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const toggleStatus = async () => {
    if (!member || submittingRef.current) return;
    const next: Member['status'] = status === 'active' ? 'inactive' : 'active';
    setError(null);
    submittingRef.current = true;
    setBusy(true);
    try {
      await api(`/api/members/${member.id}`, { method: 'PATCH', body: { status: next } });
      onSaved(
        next === 'inactive'
          ? `${member.fullName} deactivated.`
          : `${member.fullName} reactivated.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change status.');
      setConfirming(null);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const shown = detail?.member ?? member;
  const activity = detail?.audit ?? [];
  const attendanceHistory = detail?.attendanceHistory ?? [];

  return (
    <Modal
      title={
        mode === 'create'
          ? 'Add member'
          : mode === 'edit'
            ? 'Edit member'
            : (shown?.fullName ?? 'Member')
      }
      onClose={onClose}
    >
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}

      {mode !== 'create' && detailLoading ? (
        <p className="loading-note" role="status">
          <Spinner label="Loading member details…" /> Loading member details…
        </p>
      ) : null}

      {detailError ? (
        <div className="banner banner-error" role="alert">
          <span>{detailError}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-disabled={detailLoading}
            onClick={() => {
              if (!detailLoading) setDetailReload((n) => n + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

      <form onSubmit={submit} className="stack">
        <label className="field">
          <span>Full name *</span>
          <input
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
            maxLength={200}
            readOnly={!canWrite}
            disabled={!canWrite}
            autoFocus={mode === 'create'}
          />
        </label>

        <div className="field-row">
          <label className="field">
            <span>Member no.</span>
            <input value={shown?.memberNo ?? '—'} readOnly disabled />
          </label>
          <label className="field">
            <span>Date joined</span>
            <input
              type="date"
              value={joinedOn}
              onChange={(e) => setJoinedOn(e.target.value)}
              readOnly={!canWrite}
              disabled={!canWrite}
            />
          </label>
        </div>

        <label className="field">
          <span>Phone</span>
          <input
            type="tel"
            inputMode="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="09XX XXX XXXX"
            maxLength={30}
            readOnly={!canWrite}
            disabled={!canWrite}
          />
        </label>

        <label className="field">
          <span>Address</span>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={300}
            readOnly={!canWrite}
            disabled={!canWrite}
          />
        </label>

        <label className="field">
          <span>Notes</span>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            maxLength={2000}
            readOnly={!canWrite}
            disabled={!canWrite}
          />
        </label>

        {canWrite ? (
          <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
            {busy ? 'Saving…' : mode === 'create' ? 'Add member' : 'Save changes'}
          </button>
        ) : null}
      </form>

      {mode !== 'create' && shown?.attendance ? (
        <div className="attendance-section">
          <AttendanceBreakdown summary={shown.attendance} />
          {attendanceHistory.length > 0 ? (
            <div className="attendance-history">
              <h3>Recent meetings</h3>
              <ul>
                {attendanceHistory.map((item) => (
                  <li key={item.meetingId}>
                    <span>
                      {formatDate(item.meetingDate)} · {item.title}
                    </span>
                    <span className={`pill ${attendanceStatusClass(item.status)}`}>
                      {item.status ? ATTENDANCE_STATUS_LABELS[item.status] : 'Not recorded'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {mode === 'edit' && member ? (
        <div className="danger-zone">
          <div className="danger-row">
            <div>
              <strong>Membership status</strong>
              <p className="muted">
                Currently <span className={`pill ${status === 'active' ? 'pill-green' : 'pill-gray'}`}>{status}</span>
                {' — '}deactivating hides the member from new loan applications. Records stay intact.
              </p>
            </div>
            {confirming ? (
              <div className="confirm-row">
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  aria-disabled={busy}
                  onClick={() => void toggleStatus()}
                >
                  Yes, {confirming === 'deactivate' ? 'deactivate' : 'reactivate'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setConfirming(null)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={`btn btn-sm ${status === 'active' ? 'btn-danger' : 'btn-primary'}`}
                onClick={() => setConfirming(status === 'active' ? 'deactivate' : 'reactivate')}
              >
                {status === 'active' ? 'Deactivate' : 'Reactivate'}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {activity.length > 0 ? (
        <div className="activity">
          <h3>Recent activity</h3>
          <ul>
            {activity.map((entry) => (
              <li key={entry.id}>
                <span className={`badge ${actionTone(entry.action)}`}>
                  {actionLabel(entry.action)}
                </span>
                <span className="muted">{formatDateTime(entry.createdAt)}</span>
                <span className="muted">{entry.actorLabel ?? 'System'}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {mode === 'view' && shown ? (
        <div className="activity">
          <h3>Record</h3>
          <dl className="kv">
            <dt>Joined</dt>
            <dd>{formatDate(shown.joinedOn)}</dd>
            <dt>Phone</dt>
            <dd>{shown.phone || '—'}</dd>
            <dt>Address</dt>
            <dd>{shown.address || '—'}</dd>
            <dt>Notes</dt>
            <dd>{shown.notes || '—'}</dd>
          </dl>
        </div>
      ) : null}
    </Modal>
  );
}
