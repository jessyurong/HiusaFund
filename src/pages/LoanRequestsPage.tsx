import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatDateTime } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import { manilaToday } from '../../api/_shared/dates';
import { LOAN_INSTALLMENT_INTERVAL_MONTHS } from '../../api/_shared/finance';
import {
  canAccessLoanRequests,
  canCreateLoanRequest,
  canDecideLoanRequest,
  canIssueLoan,
  canReviewLoanRequests,
  type Loan,
  type LoanRequest,
  type LoanRequestStatus,
  type Member,
  type Role,
  type User,
} from '../../api/_shared/domain';
import { LOAN_REQUESTS_CHANGED_EVENT, notifyLoanRequestsChanged } from '../lib/events';
import Modal from '../components/Modal';
import IssueLoanModal from '../components/IssueLoanModal';
import Spinner from '../components/Spinner';

type StatusFilter = 'ALL' | LoanRequestStatus;
type DecisionAction = 'approve' | 'reject';

const STATUS_LABELS: Record<LoanRequestStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  FULFILLED: 'Fulfilled',
};

const STATUS_TONES: Record<LoanRequestStatus, string> = {
  PENDING: 'pill-amber',
  APPROVED: 'pill-green',
  REJECTED: 'pill-red',
  FULFILLED: 'pill-slate',
};

const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Super admin',
  president: 'President',
  treasurer: 'Treasurer',
  secretary: 'Secretary',
  auditor: 'Auditor',
};

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export default function LoanRequestsPage() {
  const { user } = useAuth();
  if (!user || !canAccessLoanRequests(user.role)) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Loan Requests</h1>
            <p className="page-sub">Request and approval workspace for officers</p>
          </div>
        </div>
        <div className="card empty">
          <p>Loan Requests are available to officers with loan-request access.</p>
        </div>
      </div>
    );
  }
  return <LoanRequestsWorkspace user={user} />;
}

function LoanRequestsWorkspace({ user }: { user: User }) {
  const canCreate = canCreateLoanRequest(user.role);
  const canReview = canReviewLoanRequests(user.role);
  const canIssue = canIssueLoan(user.role);

  const [requests, setRequests] = useState<LoanRequest[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [isCreateRequestModalOpen, setIsCreateRequestModalOpen] = useState(false);
  const [detail, setDetail] = useState<LoanRequest | null>(null);
  const [decision, setDecision] = useState<{
    request: LoanRequest;
    action: DecisionAction;
  } | null>(null);
  const [issuing, setIssuing] = useState<LoanRequest | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filter !== 'ALL') qs.set('status', filter);
      const data = await api<{ requests: LoanRequest[] }>(
        `/api/loan-requests${qs.toString() ? `?${qs}` : ''}`,
      );
      if (seq !== requestSeq.current) return;
      setRequests(data.requests);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorText(err, 'Unable to load loan requests. Check your connection and try again.'));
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
    window.addEventListener(LOAN_REQUESTS_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener(LOAN_REQUESTS_CHANGED_EVENT, refresh);
    };
  }, [load]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 5000);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const onCreated = (request: LoanRequest) => {
    setIsCreateRequestModalOpen(false);
    setFlash(`Loan request ${request.requestNo} submitted for approval.`);
    if (filter !== 'ALL') setFilter('ALL');
    notifyLoanRequestsChanged();
  };

  const onDecided = (updated: LoanRequest) => {
    setDecision(null);
    setDetail(null);
    setRequests((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    setFlash(
      updated.status === 'APPROVED'
        ? `Loan request ${updated.requestNo} approved.`
        : `Loan request ${updated.requestNo} rejected.`,
    );
    notifyLoanRequestsChanged();
  };

  const openDecision = (request: LoanRequest, action: DecisionAction) => {
    setDetail(null);
    setDecision({ request, action });
  };

  const onIssued = (loan: Loan) => {
    setIssuing(null);
    setRequests((prev) =>
      prev.map((item) =>
        item.id === loan.loanRequestId
          ? {
              ...item,
              status: 'FULFILLED' as const,
              loanId: loan.loanRequestId ?? null,
              loanNo: loan.loanRequestNo ?? null,
            }
          : item,
      ),
    );
    setFlash(
      loan.loanRequestNo
        ? `Loan ${loan.loanNo} issued from loan request ${loan.loanRequestNo}.`
        : `Loan ${loan.loanNo} issued.`,
    );
    notifyLoanRequestsChanged();
  };

  return (
    <div className="page loan-requests-page">
      <div className="page-head">
        <div>
          <h1>Loan Requests</h1>
          <p className="page-sub">
            {loading && requests.length === 0
              ? 'Loading…'
              : error && requests.length === 0
                ? 'Unable to load loan requests'
                : `${requests.length} request${requests.length === 1 ? '' : 's'} — ${
                    canReview ? 'all officer requests' : 'your own requests'
                  }`}
          </p>
        </div>
        {canCreate ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setIsCreateRequestModalOpen(true)}
          >
            + Create request
          </button>
        ) : null}
      </div>

      <p className="loan-request-note">
        Submitting or approving a request records the decision only. The treasurer or
        secretary issues the actual loan from the approved request; that disburses the loan,
        builds the schedule, and moves fund cash.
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
            aria-disabled={loading}
            onClick={() => {
              if (!loading) void load();
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

      <div className="chips" role="group" aria-label="Filter loan requests by status">
        {(
          [
            { value: 'ALL', label: 'All' },
            { value: 'PENDING', label: 'Pending' },
            { value: 'APPROVED', label: 'Approved' },
            { value: 'FULFILLED', label: 'Fulfilled' },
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
          <Spinner label="Loading loan requests…" />
        </div>
      ) : error && requests.length === 0 ? null : requests.length === 0 ? (
        <div className="card empty">
          <p>
            {filter === 'ALL'
              ? canCreate
                ? 'No loan requests filed yet.'
                : 'No loan requests awaiting review.'
              : `No ${STATUS_LABELS[filter].toLowerCase()} loan requests.`}
          </p>
          {canCreate && filter === 'ALL' ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setIsCreateRequestModalOpen(true)}
            >
              Create request
            </button>
          ) : null}
        </div>
      ) : (
        <>
          {loading ? (
            <p className="loading-note" role="status">
              Refreshing loan requests…
            </p>
          ) : null}
          <ul className="loan-request-list" aria-busy={loading}>
            {requests.map((request) => {
              const pending = request.status === 'PENDING';
              const decidable =
                pending &&
                canDecideLoanRequest(
                  { id: user.id, role: user.role },
                  { requesterId: request.requesterId, requesterRole: request.requesterRole },
                );
              const ownPending = pending && request.requesterId === user.id;
              const waitingOnSuperAdmin =
                pending && request.requesterRole === 'president' && user.role === 'president';

              return (
                <li key={request.id}>
                  <article className="loan-request-card">
                    <div className="loan-request-top">
                      <div className="loan-request-main">
                        <div className="loan-request-id-row">
                          <span className="loan-request-no">{request.requestNo}</span>
                          <span className={`pill ${STATUS_TONES[request.status]}`}>
                            {STATUS_LABELS[request.status]}
                          </span>
                        </div>
                        <h2>
                          {request.memberName}{' '}
                          <span className="loan-request-role">· {request.memberNo}</span>
                        </h2>
                        <p className="loan-request-purpose">{request.purpose}</p>
                      </div>
                      <strong className="loan-request-amount">
                        {formatCentavos(request.loanAmountCentavos)}
                      </strong>
                    </div>

                    <div className="loan-request-meta">
                      <span>
                        <span className="loan-request-meta-label">Term</span>{' '}
                        {request.termMonths} month{request.termMonths === 1 ? '' : 's'}
                        {request.termMonths % LOAN_INSTALLMENT_INTERVAL_MONTHS === 0
                          ? ' · every 5 months'
                          : ''}
                      </span>
                      <span>
                        <span className="loan-request-meta-label">Filed by</span>{' '}
                        {request.requesterName}
                      </span>
                      <span>
                        <span className="loan-request-meta-label">Request date</span>{' '}
                        {formatDate(request.requestDate)}
                      </span>
                    </div>

                    {ownPending ? (
                      <p className="loan-request-hint">
                        Awaiting approval from another authorized officer — you cannot approve your
                        own request.
                      </p>
                    ) : waitingOnSuperAdmin ? (
                      <p className="loan-request-hint">
                        President loan requests require super admin approval.
                      </p>
                    ) : null}

                    {request.status === 'FULFILLED' ? (
                      <p className="loan-request-hint">
                        Loan {request.loanNo ?? '—'} has been issued against this request.
                      </p>
                    ) : null}

                    <div className="loan-request-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setDetail(request)}
                      >
                        Details
                      </button>
                      {request.status === 'APPROVED' && canIssue ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => setIssuing(request)}
                        >
                          Issue loan
                        </button>
                      ) : null}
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

      {isCreateRequestModalOpen ? (
        <CreateRequestModal
          user={user}
          onClose={() => setIsCreateRequestModalOpen(false)}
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
          onIssue={() => setIssuing(detail)}
        />
      ) : null}

      {issuing ? (
        <IssueLoanModal
          request={issuing}
          onClose={() => setIssuing(null)}
          onIssued={onIssued}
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
  onCreated: (request: LoanRequest) => void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [memberId, setMemberId] = useState('');
  const [loanAmount, setLoanAmount] = useState('');
  const [termMonths, setTermMonths] = useState('');
  const [purpose, setPurpose] = useState('');
  const [remarks, setRemarks] = useState('');
  const [requestDate, setRequestDate] = useState(manilaToday());
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<'memberId' | 'loanAmount' | 'termMonths' | 'purpose' | 'requestDate', string>>
  >({});
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const formId = useId();
  const memberRef = useRef<HTMLSelectElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const termRef = useRef<HTMLInputElement>(null);
  const purposeRef = useRef<HTMLTextAreaElement>(null);
  const requestDateRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ members: Member[] }>('/api/members?status=active&limit=200')
      .then((data) => {
        if (!cancelled) setMembers(data.members);
      })
      .catch((err) => {
        if (!cancelled) setMembersError(errorText(err, 'Unable to load members. Check your connection and try again.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setError(null);

    const amount = loanAmount.trim();
    const term = termMonths.trim();
    const cleanPurpose = purpose.trim();

    const nextErrors: Partial<
      Record<'memberId' | 'loanAmount' | 'termMonths' | 'purpose' | 'requestDate', string>
    > = {};
    if (!memberId) {
      nextErrors.memberId = 'Choose the member requesting the loan.';
    }
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
      nextErrors.loanAmount =
        amount === ''
          ? 'Enter the loan amount.'
          : 'Loan amount must be greater than zero with up to 2 decimal places.';
    }
    if (
      !/^\d+$/.test(term) ||
      Number(term) < LOAN_INSTALLMENT_INTERVAL_MONTHS ||
      Number(term) > 60 ||
      Number(term) % LOAN_INSTALLMENT_INTERVAL_MONTHS !== 0
    ) {
      nextErrors.termMonths = `Term must be a multiple of ${LOAN_INSTALLMENT_INTERVAL_MONTHS} months (5, 10, 15, ... up to 60).`;
    }
    if (!cleanPurpose) {
      nextErrors.purpose = 'Enter the purpose for this loan.';
    }
    if (!requestDate) {
      nextErrors.requestDate = 'Select the request date.';
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      if (nextErrors.memberId) memberRef.current?.focus();
      else if (nextErrors.loanAmount) amountRef.current?.focus();
      else if (nextErrors.termMonths) termRef.current?.focus();
      else if (nextErrors.purpose) purposeRef.current?.focus();
      else if (nextErrors.requestDate) requestDateRef.current?.focus();
      return;
    }

    submitting.current = true;
    setBusy(true);
    try {
      const data = await api<{ request: LoanRequest }>('/api/loan-requests', {
        method: 'POST',
        body: {
          memberId,
          loanAmountPesos: amount,
          termMonths: Number(term),
          purpose: cleanPurpose,
          remarks: remarks.trim() || undefined,
          requestDate,
        },
      });
      onCreated(data.request);
    } catch (err) {
      setError(errorText(err, 'Could not submit the loan request.'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title="Create loan request" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <form className="stack" onSubmit={submit} noValidate>
        <div className="loan-request-requester-box">
          <div>
            <span className="loan-request-meta-label">Requester ID</span>
            <span className="mono">{user.id}</span>
          </div>
          <div>
            <span className="loan-request-meta-label">Requester name</span>
            <span>{user.displayName}</span>
          </div>
        </div>

        <label className="field">
          <span>Member *</span>
          <select
            ref={memberRef}
            value={memberId}
            onChange={(e) => {
              setMemberId(e.target.value);
              setFieldErrors((current) => ({ ...current, memberId: undefined }));
            }}
            aria-invalid={fieldErrors.memberId ? true : undefined}
            aria-describedby={fieldErrors.memberId ? `${formId}-member-error` : undefined}
            required
            autoFocus
          >
            <option value="">
              {membersError ?? 'Choose a member…'}
            </option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.memberNo} · {member.fullName}
              </option>
            ))}
          </select>
          {fieldErrors.memberId ? (
            <span id={`${formId}-member-error`} className="field-error">
              {fieldErrors.memberId}
            </span>
          ) : null}
        </label>

        <div className="field-row">
          <label className="field">
            <span>Loan amount (₱) *</span>
            <input
              ref={amountRef}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={loanAmount}
              onChange={(e) => {
                setLoanAmount(e.target.value);
                setFieldErrors((current) => ({ ...current, loanAmount: undefined }));
              }}
              maxLength={20}
              placeholder="e.g. 5000"
              aria-invalid={fieldErrors.loanAmount ? true : undefined}
              aria-describedby={fieldErrors.loanAmount ? `${formId}-amount-error` : undefined}
              required
            />
            {fieldErrors.loanAmount ? (
              <span id={`${formId}-amount-error`} className="field-error">
                {fieldErrors.loanAmount}
              </span>
            ) : null}
          </label>
          <label className="field">
            <span>Term (months) *</span>
            <input
              ref={termRef}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              value={termMonths}
              onChange={(e) => {
                setTermMonths(e.target.value);
                setFieldErrors((current) => ({ ...current, termMonths: undefined }));
              }}
              placeholder="e.g. 10"
              aria-invalid={fieldErrors.termMonths ? true : undefined}
              aria-describedby={`${formId}-term-hint${fieldErrors.termMonths ? ` ${formId}-term-error` : ''}`}
              required
            />
            <span id={`${formId}-term-hint`} className="muted">
              Multiple of 5 — payments due every 5 months.
            </span>
            {fieldErrors.termMonths ? (
              <span id={`${formId}-term-error`} className="field-error">
                {fieldErrors.termMonths}
              </span>
            ) : null}
          </label>
        </div>

        <label className="field">
          <span>Request date *</span>
          <input
            ref={requestDateRef}
            type="date"
            value={requestDate}
            onChange={(e) => {
              setRequestDate(e.target.value);
              setFieldErrors((current) => ({ ...current, requestDate: undefined }));
            }}
            aria-invalid={fieldErrors.requestDate ? true : undefined}
            aria-describedby={fieldErrors.requestDate ? `${formId}-date-error` : undefined}
            required
          />
          {fieldErrors.requestDate ? (
            <span id={`${formId}-date-error`} className="field-error">
              {fieldErrors.requestDate}
            </span>
          ) : null}
        </label>

        <label className="field">
          <span>Purpose *</span>
          <textarea
            ref={purposeRef}
            value={purpose}
            onChange={(e) => {
              setPurpose(e.target.value);
              setFieldErrors((current) => ({ ...current, purpose: undefined }));
            }}
            maxLength={300}
            rows={2}
            placeholder="Why does the member need this loan?"
            aria-invalid={fieldErrors.purpose ? true : undefined}
            aria-describedby={fieldErrors.purpose ? `${formId}-purpose-error` : undefined}
            required
          />
          {fieldErrors.purpose ? (
            <span id={`${formId}-purpose-error`} className="field-error">
              {fieldErrors.purpose}
            </span>
          ) : null}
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
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-disabled={busy}
          >
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" aria-disabled={busy}>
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
  onIssue,
}: {
  request: LoanRequest;
  actor: User;
  onClose: () => void;
  onApprove: () => void;
  onReject: () => void;
  onIssue: () => void;
}) {
  const pending = request.status === 'PENDING';
  const decidable =
    pending &&
    canDecideLoanRequest(
      { id: actor.id, role: actor.role },
      { requesterId: request.requesterId, requesterRole: request.requesterRole },
    );

  let pendingNote: string | null = null;
  if (pending && !decidable) {
    if (request.requesterId === actor.id) {
      pendingNote =
        'You cannot approve or reject your own request. Another authorized officer must decide it.';
    } else if (request.requesterRole === 'president') {
      pendingNote = 'President loan requests require super admin approval.';
    } else {
      pendingNote = 'Awaiting review by an authorized approver.';
    }
  }

  return (
    <Modal
      title={`Loan request ${request.requestNo}`}
      onClose={onClose}
      footer={
        <>
          {request.status === 'APPROVED' && canIssueLoan(actor.role) ? (
            <button type="button" className="btn btn-primary" onClick={onIssue}>
              Issue loan
            </button>
          ) : null}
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
        <dt>Member</dt>
        <dd>
          {request.memberName}
          <br />
          <span className="muted mono loan-request-id">{request.memberNo}</span>
        </dd>
        <dt>Loan amount</dt>
        <dd>{formatCentavos(request.loanAmountCentavos)}</dd>
        <dt>Term</dt>
        <dd>{request.termMonths} month{request.termMonths === 1 ? '' : 's'}</dd>
        <dt>Purpose</dt>
        <dd>{request.purpose}</dd>
        <dt>Remarks</dt>
        <dd>{request.remarks ?? '—'}</dd>
        <dt>Requester</dt>
        <dd>
          {request.requesterName} · {ROLE_LABELS[request.requesterRole]}
          <br />
          <span className="muted mono loan-request-id">{request.requesterId}</span>
        </dd>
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
        {request.status === 'FULFILLED' ? (
          <>
            <dt>Issued loan</dt>
            <dd>
              {request.loanNo ?? '—'}
              <br />
              <span className="muted mono loan-request-id">{request.loanId ?? '—'}</span>
            </dd>
          </>
        ) : null}
        <dt>Rejection reason</dt>
        <dd>{request.rejectionReason ?? '—'}</dd>
        <dt>Last updated</dt>
        <dd>{formatDateTime(request.updatedAt)}</dd>
      </dl>

      {pendingNote ? <p className="loan-request-hint">{pendingNote}</p> : null}
      {decidable ? (
        <p className="loan-request-hint">
          Approval records the decision only and does not issue the loan or move fund cash.
        </p>
      ) : null}
      {request.status === 'APPROVED' ? (
        <p className="loan-request-hint">
          Approved and ready to issue. The treasurer or secretary can disburse from this
          request; the amount and term must match.
        </p>
      ) : null}
      {request.status === 'FULFILLED' ? (
        <p className="loan-request-hint">
          This request has been fulfilled by the linked loan. It cannot be issued again.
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
  request: LoanRequest;
  action: DecisionAction;
  onClose: () => void;
  onDecided: (request: LoanRequest) => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const reasonId = useId();
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  const approving = action === 'approve';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setError(null);

    if (!approving && !reason.trim()) {
      setReasonError('Enter a reason for rejecting this request.');
      reasonRef.current?.focus();
      return;
    }
    setReasonError(null);

    submitting.current = true;
    setBusy(true);
    try {
      const data = await api<{ request: LoanRequest }>(`/api/loan-requests/${request.id}`, {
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
          approving ? 'Unable to approve the loan request.' : 'Unable to reject the loan request.',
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
      <form className="stack" onSubmit={submit} noValidate>
        <div className="preview-box">
          <div className="loan-request-top">
            <div className="loan-request-main">
              <strong>{request.memberName}</strong>
              <p className="loan-request-hint">
                {request.memberNo} · {request.termMonths} month
                {request.termMonths === 1 ? '' : 's'}
              </p>
            </div>
            <strong className="loan-request-amount">
              {formatCentavos(request.loanAmountCentavos)}
            </strong>
          </div>
          <p className="loan-request-hint">{request.purpose}</p>
        </div>

        {approving ? (
          <p className="loan-request-hint">
            Confirm approval of this loan request. Approval records the decision only — it does not
            issue the loan or move fund cash.
          </p>
        ) : (
          <label className="field">
            <span>Rejection reason *</span>
            <textarea
              ref={reasonRef}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError(null);
              }}
              maxLength={1000}
              rows={3}
              placeholder="Explain why this request is rejected"
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? reasonId : undefined}
              required={!approving}
              autoFocus
            />
            {reasonError ? (
              <span id={reasonId} className="field-error">
                {reasonError}
              </span>
            ) : null}
          </label>
        )}

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-disabled={busy}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={approving ? 'btn btn-primary' : 'btn btn-danger'}
            aria-disabled={busy}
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
