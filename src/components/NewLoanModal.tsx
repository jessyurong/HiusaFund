import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { manilaToday } from '../../api/_shared/dates';
import {
  LOAN_INSTALLMENT_INTERVAL_MONTHS,
  buildInstallmentSchedule,
  checkLoanEligibility,
  computeFlatInterestCentavos,
} from '../../api/_shared/finance';
import { formatCentavos, pesosToCentavos } from '../../api/_shared/money';
import type { Loan, LoanRequest, Member, Settings } from '../../api/_shared/domain';
import Modal from './Modal';
import { AttendanceBreakdown } from './AttendanceSummaryView';

interface Props {
  members: Member[];
  settings: Settings | null;
  availableFundsCentavos: number;
  approvedRequests: LoanRequest[];
  onClose: () => void;
  onSaved: (loan: Loan, message: string) => void;
}

export default function NewLoanModal({
  members,
  settings,
  availableFundsCentavos,
  approvedRequests,
  onClose,
  onSaved,
}: Props) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [mode, setMode] = useState<'request' | 'exception'>('exception');
  const [requestId, setRequestId] = useState('');
  const [exceptionReason, setExceptionReason] = useState('');
  const [memberId, setMemberId] = useState(members[0]?.id ?? '');
  const [principalPesos, setPrincipalPesos] = useState('');
  const [termMonths, setTermMonths] = useState('5');
  const [issuedOn, setIssuedOn] = useState(manilaToday());
  const [purpose, setPurpose] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const selectedMember = members.find((m) => m.id === memberId);
  const attendance = selectedMember?.attendance;
  const selectedRequest = approvedRequests.find((r) => r.id === requestId) ?? null;
  const requestLocked = mode === 'request' && Boolean(selectedRequest);

  useEffect(() => {
    if (!selectedRequest) return;
    setMemberId(selectedRequest.memberId);
    setPrincipalPesos(String(Math.round(selectedRequest.loanAmountCentavos / 100) / 100));
    setTermMonths(String(selectedRequest.termMonths));
    setPurpose(selectedRequest.purpose);
  }, [selectedRequest?.id]);

  const preview = useMemo(() => {
    if (!settings) return null;
    let principalCentavos: number;
    try {
      principalCentavos = pesosToCentavos(principalPesos);
    } catch {
      return null;
    }
    if (principalCentavos <= 0) return null;
    if (!/^\d+$/.test(termMonths.trim())) return null;
    const term = Number(termMonths.trim());
    if (
      !Number.isInteger(term) ||
      term < LOAN_INSTALLMENT_INTERVAL_MONTHS ||
      term > 60 ||
      term % LOAN_INSTALLMENT_INTERVAL_MONTHS !== 0
    ) {
      return null;
    }
    const interestCentavos = computeFlatInterestCentavos(
      principalCentavos,
      settings.interestRatePct,
    );
    const totalCentavos = principalCentavos + interestCentavos;
    const schedule = buildInstallmentSchedule({
      principalCentavos,
      interestCentavos,
      termMonths: term,
      issuedOn: issuedOn || manilaToday(),
    });
    const eligibility = checkLoanEligibility({
      principalCentavos,
      maxLoanCentavos: settings.maxLoanCentavos,
      availableFundsCentavos,
    });
    return { principalCentavos, interestCentavos, totalCentavos, schedule, eligibility };
  }, [principalPesos, termMonths, issuedOn, settings, availableFundsCentavos]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    if (mode === 'request' && !selectedRequest) {
      setError('Select an approved loan request.');
      return;
    }
    if (mode === 'exception' && !exceptionReason.trim()) {
      setError('Enter an exception reason.');
      return;
    }
    if (!preview) {
      setError('Enter a valid loan amount and a term that is a multiple of 5 months (5–60).');
      return;
    }
    if (!preview.eligibility.ok) {
      setError(preview.eligibility.message);
      return;
    }
    if (!attendance?.eligible) {
      setError(
        attendance
          ? attendance.newMemberRequirement
            ? `New members must attend at least ${attendance.newMemberRequirement.requiredCount} meetings before borrowing: ${attendance.newMemberRequirement.qualifyingCount} attended so far.`
            : `Attendance requirement not met: ${attendance.qualifyingCount} of the last ${attendance.windowSize} meetings count toward attendance (needs at least ${attendance.requiredCount}).`
          : 'Attendance status is unavailable for this member. Refresh and try again.',
      );
      return;
    }
    setError(null);
    submittingRef.current = true;
    setBusy(true);
    try {
      const data = await api<{ loan: Loan }>('/api/loans', {
        method: 'POST',
        body: {
          memberId,
          principalPesos,
          termMonths: Number(termMonths),
          issuedOn,
          purpose,
          idempotencyKey,
          ...(mode === 'request' && selectedRequest
            ? { loanRequestId: selectedRequest.id }
            : { exceptionReason: exceptionReason.trim() }),
        },
      });
      onSaved(
        data.loan,
        `Loan ${data.loan.loanNo} issued to ${data.loan.memberName} for ${formatCentavos(data.loan.principalCentavos)}.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not issue loan.');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const blocked =
    !preview ||
    !preview.eligibility.ok ||
    !attendance?.eligible ||
    (mode === 'request' && !selectedRequest) ||
    (mode === 'exception' && !exceptionReason.trim());

  return (
    <Modal title="New loan" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}

      {members.length === 0 ? (
        <p className="muted">Add an active member before issuing a loan.</p>
      ) : !settings ? (
        <p className="muted">Loan settings are not configured yet.</p>
      ) : (
        <form onSubmit={submit} className="stack">
          <div className="loan-limits">
            <span>
              Available funds: <strong>{formatCentavos(availableFundsCentavos)}</strong>
            </span>
            <span>
              Max loan: <strong>{formatCentavos(settings.maxLoanCentavos)}</strong>
            </span>
            <span>
              Interest: <strong>{settings.interestRatePct}% flat</strong>
            </span>
          </div>

          <div className="chips" role="group" aria-label="Loan source">
            <button
              type="button"
              className={`chip ${mode === 'request' ? 'chip-on' : ''}`}
              aria-pressed={mode === 'request'}
              onClick={() => setMode('request')}
            >
              From approved request
            </button>
            <button
              type="button"
              className={`chip ${mode === 'exception' ? 'chip-on' : ''}`}
              aria-pressed={mode === 'exception'}
              onClick={() => setMode('exception')}
            >
              Exception
            </button>
          </div>

          {mode === 'request' ? (
            <label className="field">
              <span>Approved request *</span>
              <select value={requestId} onChange={(e) => setRequestId(e.target.value)}>
                <option value="">Select an approved request…</option>
                {approvedRequests.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.requestNo} — {r.memberName} ({formatCentavos(r.loanAmountCentavos)},{' '}
                    {r.termMonths} mo)
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="field">
              <span>Exception reason *</span>
              <textarea
                value={exceptionReason}
                onChange={(e) => setExceptionReason(e.target.value)}
                maxLength={300}
                rows={2}
                placeholder="Why is this loan not tied to an approved request?"
                required
              />
            </label>
          )}

          {selectedRequest ? (
            <p className="muted">
              Issuing from {selectedRequest.requestNo} for {selectedRequest.memberName}. Amount
              and term are locked to the approval.
            </p>
          ) : null}

          <label className="field">
            <span>Member *</span>
            <select
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              disabled={requestLocked}
              required
            >
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.memberNo} — {m.fullName}
                </option>
              ))}
            </select>
          </label>

          {selectedMember ? (
            attendance ? (
              <>
                <AttendanceBreakdown summary={attendance} />
                {!attendance.eligible ? (
                  <div className="banner banner-error" role="alert">
                    {attendance.newMemberRequirement
                      ? `New members must attend at least ${attendance.newMemberRequirement.requiredCount} meetings before borrowing; attended ${attendance.newMemberRequirement.qualifyingCount} so far.`
                      : `Needs at least ${attendance.requiredCount} of the last ${attendance.windowSize} meetings to borrow; currently ${attendance.qualifyingCount}.`}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="banner banner-error" role="alert">
                Attendance status is unavailable for this member. Close and refresh the page.
              </div>
            )
          ) : null}

          <div className="field-row">
            <label className="field">
              <span>Loan amount (₱) *</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                value={principalPesos}
                onChange={(e) => setPrincipalPesos(e.target.value)}
                disabled={requestLocked}
                placeholder="2000.00"
                required
                autoFocus
              />
            </label>
            <label className="field">
              <span>Term (months) *</span>
              <input
                type="number"
                inputMode="numeric"
                min={LOAN_INSTALLMENT_INTERVAL_MONTHS}
                max="60"
                step={LOAN_INSTALLMENT_INTERVAL_MONTHS}
                value={termMonths}
                onChange={(e) => setTermMonths(e.target.value)}
                disabled={requestLocked}
                required
              />
              <span className="muted">
                Multiple of 5 months — payments due every 5 months.
              </span>
            </label>
          </div>

          <label className="field">
            <span>Date issued *</span>
            <input
              type="date"
              value={issuedOn}
              onChange={(e) => setIssuedOn(e.target.value)}
              required
            />
          </label>

          <label className="field">
            <span>Purpose</span>
            <input
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              disabled={requestLocked}
              placeholder="e.g. Sari-sari store restock"
              maxLength={300}
            />
          </label>

          {preview ? (
            <div className="preview-box">
              {!preview.eligibility.ok ? (
                <div className="banner banner-error" role="alert">
                  {preview.eligibility.code === 'EXCEEDS_MAX'
                    ? `Exceeds maximum loan of ${formatCentavos(settings.maxLoanCentavos)}.`
                    : preview.eligibility.code === 'INSUFFICIENT_FUNDS'
                      ? `Exceeds available funds (${formatCentavos(availableFundsCentavos)}).`
                      : preview.eligibility.message}
                </div>
              ) : null}

              <dl className="kv">
                <dt>Principal</dt>
                <dd>{formatCentavos(preview.principalCentavos)}</dd>
                <dt>Interest ({settings.interestRatePct}% snapshot)</dt>
                <dd>{formatCentavos(preview.interestCentavos)}</dd>
                <dt>Total payable</dt>
                <dd>
                  <strong>{formatCentavos(preview.totalCentavos)}</strong>
                </dd>
                <dt>First due date</dt>
                <dd>{preview.schedule[0].dueOn}</dd>
                <dt>Maturity date</dt>
                <dd>{preview.schedule[preview.schedule.length - 1].dueOn}</dd>
                <dt>Payments</dt>
                <dd>
                  {preview.schedule.length} installment{preview.schedule.length === 1 ? '' : 's'}{' '}
                  · every {LOAN_INSTALLMENT_INTERVAL_MONTHS} months
                </dd>
                <dt>Installment</dt>
                <dd>
                  {formatCentavos(
                    preview.schedule[0].principalCentavos + preview.schedule[0].interestCentavos,
                  )}{' '}
                  / 5 months
                  {preview.schedule.length > 1 ? ' (last adjusted for rounding)' : ''}
                </dd>
              </dl>
            </div>
          ) : null}

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={busy || blocked}
          >
            {busy ? 'Issuing loan…' : 'Issue loan'}
          </button>
        </form>
      )}
    </Modal>
  );
}
