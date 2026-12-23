import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatDateTime } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import { manilaToday } from '../../api/_shared/dates';
import {
  canAccessLoadRequests,
  canCreateLoadRequest,
  canDecideLoadRequest,
  canReviewLoadRequests,
  type LoadRequest,
  type LoadRequestStatus,
  type Role,
  type User,
} from '../../api/_shared/domain';
import { LOAD_REQUESTS_CHANGED_EVENT, notifyLoadRequestsChanged } from '../lib/events';
import Modal from '../components/Modal';
import Spinner from '../components/Spinner';

type StatusFilter = 'ALL' | LoadRequestStatus;
type DecisionAction = 'approve' | 'reject';

const STATUS_LABELS: Record<LoadRequestStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

const STATUS_TONES: Record<LoadRequestStatus, string> = {
  PENDING: 'pill-amber',
  APPROVED: 'pill-green',
  REJECTED: 'pill-red',
};

const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Super admin',
  president: 'President',
  treasurer: 'Treasurer',
  secretary: 'Secretary',
  auditor: 'Auditor',
};

const NETWORK_SUGGESTIONS = ['Globe', 'TM', 'Smart', 'TNT', 'DITO', 'GOMO', 'Sun'];

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export default function LoadRequestsPage() {
  const { user } = useAuth();
  if (!user || !canAccessLoadRequests(user.role)) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Load Requests</h1>
            <p className="page-sub">Request and approval workspace for officers</p>
          </div>
        </div>
        <div className="card empty">
          <p>Load Requests are available to officers with load-request access.</p>
        </div>
      </div>
    );
  }
  return <LoadRequestsWorkspace user={user} />;
}

function LoadRequestsWorkspace({ user }: { user: User }) {
  const canCreate = canCreateLoadRequest(user.role);
  const canReview = canReviewLoadRequests(user.role);

  const [requests, setRequests] = useState<LoadRequest[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [detail, setDetail] = useState<LoadRequest | null>(null);
  const [decision, setDecision] = useState<{
    request: LoadRequest;
    action: DecisionAction;
  } | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filter !== 'ALL') qs.set('status', filter);
      const data = await api<{ requests: LoadRequest[] }>(
        `/api/load-requests${qs.toString() ? `?${qs}` : ''}`,
      );
      if (seq !== requestSeq.current) return;
      setRequests(data.requests);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorText(err, 'Failed to load load requests.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener('focus', refresh);
    window.addEventListener(LOAD_REQUESTS_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener(LOAD_REQUESTS_CHANGED_EVENT, refresh);
    };
  }, [load]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 5000);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const onCreated = (request: LoadRequest) => {
    setShowCreate(false);
    setFlash(`Load request ${request.requestNo} submitted for approval.`);
    if (filter !== 'ALL') setFilter('ALL');
    notifyLoadRequestsChanged();
  };

  const onDecided = (updated: LoadRequest) => {
    setDecision(null);
    setDetail(null);
    setRequests((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    setFlash(
      updated.status === 'APPROVED'
        ? `Load request ${updated.requestNo} approved.`
        : `Load request ${updated.requestNo} rejected.`,
    );
    notifyLoadRequestsChanged();
  };

  const openDecision = (request: LoadRequest, action: DecisionAction) => {
    setDetail(null);
    setDecision({ request, action });
  };

  return (
    <div className="page load-requests-page">
      <div className="page-head">
        <div>
          <h1>Load Requests</h1>
          <p className="page-sub">
            {loading && requests.length === 0
              ? 'Loading…'
              : error && requests.length === 0
                ? 'Could not load load requests'
                : `${requests.length} request${requests.length === 1 ? '' : 's'} — ${
                    canReview ? 'all officer requests' : 'your own requests'
                  }`}
          </p>
        </div>
        {canCreate ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowCreate(true)}
          >
            + Create request
          </button>
        ) : null}
      </div>

      <p className="load-request-note">
        Submitting or approving a request records the decision only. It does not disburse load or
        deduct fund cash — actual disbursement is recorded separately.
      </p>

      {flash ? (
        <div className="banner banner-ok" role="status">
          {flash}
        </div>
      ) : null}

      {error ? (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={loading}
            onClick={() => void load()}
          >
            Retry
          </button>
        </div>
      ) : null}

      <div className="chips" role="group" aria-label="Filter load requests by status">
        {(
          [
            { value: 'ALL', label: 'All' },
            { value: 'PENDING', label: 'Pending' },
            { value: 'APPROVED', label: 'Approved' },
            { value: 'REJECTED', label: 'Rejected' },
          ] as const
        ).map((option) => (
          <button
            key={option.value}
            type="button"
            className={`chip ${filter === option.value ? 'chip-on' : ''}`}
            aria-pressed={filter === option.value}
            onClick={() => setFilter(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>

      {loading && requests.length === 0 ? (
        <div className="card center" aria-busy="true">
          <Spinner label="Loading load requests…" />
        </div>
      ) : error && requests.length === 0 ? null : requests.length === 0 ? (
        <div className="card empty">
          <p>
            {filter === 'ALL'
              ? canCreate
                ? 'No load requests filed yet.'
                : 'No load requests awaiting review.'
              : `No ${STATUS_LABELS[filter].toLowerCase()} load requests.`}
          </p>
          {canCreate && filter === 'ALL' ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowCreate(true)}
            >
              Create request
            </button>
          ) : null}
        </div>
      ) : (
        <>
          {loading ? (
            <p className="loading-note" role="status">
              Refreshing load requests…
            </p>
          ) : null}
          <ul className="load-request-list" aria-busy={loading}>
            {requests.map((request) => {
              const pending = request.status === 'PENDING';
              const decidable =
                pending &&
                canDecideLoadRequest(
                  { id: user.id, role: user.role },
                  { requesterId: request.requesterId, requesterRole: request.requesterRole },
                );
              const ownPending = pending && request.requesterId === user.id;
              const waitingOnSuperAdmin =
                pending && request.requesterRole === 'president' && user.role === 'president';

              return (
                <li key={request.id}>
                  <article className="load-request-card">
                    <div className="load-request-top">
                      <div className="load-request-main">
                        <div className="load-request-id-row">
                          <span className="load-request-no">{request.requestNo}</span>
                          <span className={`pill ${STATUS_TONES[request.status]}`}>
                            {STATUS_LABELS[request.status]}
                          </span>
                        </div>
                        <h2>
                          {request.requesterName}{' '}
                          <span className="load-request-role">
                            · {ROLE_LABELS[request.requesterRole]}
                          </span>
                        </h2>
                        <p className="load-request-purpose">{request.purpose}</p>
                      </div>
                      <strong className="load-request-amount">
                        {formatCentavos(request.loadAmountCentavos)}
                      </strong>
                    </div>

                    <div className="load-request-meta">
                      <span>
                        <span className="load-request-meta-label">Mobile</span>{' '}
                        {request.mobileNumber}
                      </span>
                      <span>
                        <span className="load-request-meta-label">Network</span>{' '}
                        {request.networkProvider}
                      </span>
                      <span>
                        <span className="load-request-meta-label">Request date</span>{' '}
                        {formatDate(request.requestDate)}
                      </span>
                    </div>

                    {ownPending ? (
                      <p className="load-request-hint">
                        Awaiting approval from another authorized officer — you cannot approve your
                        own request.
                      </p>
                    ) : waitingOnSuperAdmin ? (
                      <p className="load-request-hint">
                        President load requests require super admin approval.
                      </p>
                    ) : null}

                    <div className="load-request-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setDetail(request)}
                      >
                        Details
                      </button>
                      {decidable ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => openDecision(request, 'reject')}
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => openDecision(request, 'approve')}
                          >
                            Approve
                          </button>
                        </>
                      ) : null}
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {showCreate ? (
        <CreateRequestModal
          user={user}
          onClose={() => setShowCreate(false)}
          onCreated={onCreated}
        />
      ) : null}

      {detail ? (
        <DetailsModal
          request={detail}
          actor={user}
          onClose={() => setDetail(null)}
          onApprove={() => openDecision(detail, 'approve')}
          onReject={() => openDecision(detail, 'reject')}
        />
      ) : null}

      {decision ? (
        <DecisionModal
          request={decision.request}
          action={decision.action}
          onClose={() => setDecision(null)}
          onDecided={onDecided}
        />
      ) : null}
    </div>
  );
}

function CreateRequestModal({
  user,
  onClose,
  onCreated,
}: {
  user: User;
  onClose: () => void;
  onCreated: (request: LoadRequest) => void;
}) {
  const [mobileNumber, setMobileNumber] = useState('');
  const [networkProvider, setNetworkProvider] = useState('');
  const [loadAmount, setLoadAmount] = useState('');
  const [purpose, setPurpose] = useState('');
  const [remarks, setRemarks] = useState('');
  const [requestDate, setRequestDate] = useState(manilaToday());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setError(null);

    const mobile = mobileNumber.trim();
    const network = networkProvider.trim();
    const amount = loadAmount.trim();
    const cleanPurpose = purpose.trim();

    if (!/^[0-9+\-\s()]{7,20}$/.test(mobile)) {
      setError('Enter a valid mobile number (digits, spaces, +, -, and () only).');
      return;
    }
    const digits = mobile.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      setError('Enter a valid mobile number (7–15 digits).');
      return;
    }
    if (!network) {
      setError('Network provider is required.');
      return;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
      setError('Load amount must be greater than zero with up to 2 decimal places.');
      return;
    }
    if (!cleanPurpose) {
      setError('Purpose is required.');
      return;
    }
    if (!requestDate) {
      setError('Request date is required.');
      return;
    }

    submitting.current = true;
    setBusy(true);
    try {
      const data = await api<{ request: LoadRequest }>('/api/load-requests', {
        method: 'POST',
        body: {
          mobileNumber: mobile,
          networkProvider: network,
          loadAmountPesos: amount,
          purpose: cleanPurpose,
          remarks: remarks.trim() || undefined,
          requestDate,
        },
      });
      onCreated(data.request);
    } catch (err) {
      setError(errorText(err, 'Could not submit the load request.'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title="Create load request" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <form className="stack" onSubmit={submit}>
        <div className="load-request-requester-box">
          <div>
            <span className="load-request-meta-label">Requester ID</span>
            <span className="mono">{user.id}</span>
          </div>
          <div>
            <span className="load-request-meta-label">Requester name</span>
            <span>{user.displayName}</span>
          </div>
        </div>

        <div className="field-row">
          <label className="field">
            <span>Mobile number *</span>
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={mobileNumber}
              onChange={(e) => setMobileNumber(e.target.value)}
              maxLength={30}
              placeholder="e.g. 09171234567"
              required
              autoFocus
            />
          </label>
          <label className="field">
            <span>Network provider *</span>
            <input
              value={networkProvider}
              onChange={(e) => setNetworkProvider(e.target.value)}
              list="load-network-providers"
              maxLength={60}
              placeholder="e.g. Globe, Smart, DITO"
              required
            />
            <datalist id="load-network-providers">
              {NETWORK_SUGGESTIONS.map((provider) => (
                <option key={provider} value={provider} />
              ))}
            </datalist>
          </label>
        </div>

        <div className="field-row">
          <label className="field">
            <span>Load amount (₱) *</span>
            <input
              type="text"
              inputMode="decimal"
              value={loadAmount}
              onChange={(e) => setLoadAmount(e.target.value)}
              maxLength={20}
              placeholder="e.g. 50"
              required
            />
          </label>
          <label className="field">
            <span>Request date *</span>
            <input
              type="date"
              value={requestDate}
              onChange={(e) => setRequestDate(e.target.value)}
              required
            />
          </label>
        </div>

        <label className="field">
          <span>Purpose *</span>
          <textarea
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            maxLength={300}
            rows={2}
            placeholder="Why is this load needed?"
            required
          />
        </label>

        <label className="field">
          <span>Remarks (optional)</span>
          <textarea
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            maxLength={1000}
            rows={2}
            placeholder="Optional additional details"
          />
        </label>

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Submitting…' : 'Submit request'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DetailsModal({
  request,
  actor,
  onClose,
  onApprove,
  onReject,
}: {
  request: LoadRequest;
  actor: User;
  onClose: () => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const pending = request.status === 'PENDING';
  const decidable =
    pending &&
    canDecideLoadRequest(
      { id: actor.id, role: actor.role },
      { requesterId: request.requesterId, requesterRole: request.requesterRole },
    );

  let pendingNote: string | null = null;
  if (pending && !decidable) {
    if (request.requesterId === actor.id) {
      pendingNote =
        'You cannot approve or reject your own request. Another authorized officer must decide it.';
    } else if (request.requesterRole === 'president') {
      pendingNote = 'President load requests require super admin approval.';
    } else {
      pendingNote = 'Awaiting review by an authorized approver.';
    }
  }

  return (
    <Modal
      title={`Load request ${request.requestNo}`}
      onClose={onClose}
      footer={
        <>
          {decidable ? (
            <>
              <button type="button" className="btn btn-danger" onClick={onReject}>
                Reject
              </button>
              <button type="button" className="btn btn-primary" onClick={onApprove}>
                Approve
              </button>
            </>
          ) : null}
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <dl className="kv">
        <dt>Status</dt>
        <dd>
          <span className={`pill ${STATUS_TONES[request.status]}`}>
            {STATUS_LABELS[request.status]}
          </span>
        </dd>
        <dt>Requester</dt>
        <dd>
          {request.requesterName} · {ROLE_LABELS[request.requesterRole]}
          <br />
          <span className="muted mono load-request-id">{request.requesterId}</span>
        </dd>
        <dt>Mobile number</dt>
        <dd>{request.mobileNumber}</dd>
        <dt>Network provider</dt>
        <dd>{request.networkProvider}</dd>
        <dt>Load amount</dt>
        <dd>{formatCentavos(request.loadAmountCentavos)}</dd>
        <dt>Purpose</dt>
        <dd>{request.purpose}</dd>
        <dt>Remarks</dt>
        <dd>{request.remarks ?? '—'}</dd>
        <dt>Request date</dt>
        <dd>{formatDate(request.requestDate)}</dd>
        <dt>Filed at</dt>
        <dd>{formatDateTime(request.createdAt)}</dd>
        <dt>Approver</dt>
        <dd>{request.approverName ?? '—'}</dd>
        <dt>Approval date</dt>
        <dd>{request.approvedOn ? formatDate(request.approvedOn) : '—'}</dd>
        <dt>Decision time</dt>
        <dd>{request.approvedAt ? formatDateTime(request.approvedAt) : '—'}</dd>
        <dt>Rejection reason</dt>
        <dd>{request.rejectionReason ?? '—'}</dd>
        <dt>Last updated</dt>
        <dd>{formatDateTime(request.updatedAt)}</dd>
      </dl>

      {pendingNote ? <p className="load-request-hint">{pendingNote}</p> : null}
      {decidable ? (
        <p className="load-request-hint">
          Approval records the decision only and does not disburse load or deduct fund cash.
        </p>
      ) : null}
    </Modal>
  );
}

function DecisionModal({
  request,
  action,
  onClose,
  onDecided,
}: {
  request: LoadRequest;
  action: DecisionAction;
  onClose: () => void;
  onDecided: (request: LoadRequest) => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  const approving = action === 'approve';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setError(null);

    if (!approving && !reason.trim()) {
      setError('Rejection reason is required.');
      return;
    }

    submitting.current = true;
    setBusy(true);
    try {
      const data = await api<{ request: LoadRequest }>(`/api/load-requests/${request.id}`, {
        method: 'PATCH',
        body: approving
          ? { action: 'approve' }
          : { action: 'reject', rejectionReason: reason.trim() },
      });
      onDecided(data.request);
    } catch (err) {
      setError(
        errorText(
          err,
          approving ? 'Could not approve the load request.' : 'Could not reject the load request.',
        ),
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      title={approving ? `Approve ${request.requestNo}?` : `Reject ${request.requestNo}`}
      onClose={onClose}
    >
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <form className="stack" onSubmit={submit}>
        <div className="preview-box">
          <div className="load-request-top">
            <div className="load-request-main">
              <strong>{request.requesterName}</strong>
              <p className="load-request-hint">
                {request.networkProvider} · {request.mobileNumber}
              </p>
            </div>
            <strong className="load-request-amount">
              {formatCentavos(request.loadAmountCentavos)}
            </strong>
          </div>
          <p className="load-request-hint">{request.purpose}</p>
        </div>

        {approving ? (
          <p className="load-request-hint">
            Confirm approval of this load request. Approval records the decision only — it does not
            disburse load or deduct fund cash.
          </p>
        ) : (
          <label className="field">
            <span>Rejection reason *</span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="Explain why this request is rejected"
              required
              autoFocus
            />
          </label>
        )}

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={approving ? 'btn btn-primary' : 'btn btn-danger'}
            disabled={busy}
          >
            {busy
              ? approving
                ? 'Approving…'
                : 'Rejecting…'
              : approving
                ? 'Confirm approval'
                : 'Reject request'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
