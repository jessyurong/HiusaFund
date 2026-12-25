import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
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

type FieldErrors = Partial<
  Record<
    | 'requestId'
    | 'exceptionReason'
    | 'memberId'
    | 'principalPesos'
    | 'termMonths'
    | 'issuedOn'
    | 'attendance',
    string
  >
>;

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
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const submittingRef = useRef(false);
  const formId = useId();
  const requestRef = useRef<HTMLSelectElement>(null);
  const exceptionRef = useRef<HTMLTextAreaElement>(null);
  const memberRef = useRef<HTMLSelectElement>(null);
  const principalRef = useRef<HTMLInputElement>(null);
  const termRef = useRef<HTMLInputElement>(null);
  const issuedOnRef = useRef<HTMLInputElement>(null);
  const attendanceRef = useRef<HTMLDivElement>(null);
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

  const focusFirstError = (errors: FieldErrors) => {
    if (errors.requestId) requestRef.current?.focus();
    else if (errors.exceptionReason) exceptionRef.current?.focus();
    else if (errors.memberId) memberRef.current?.focus();
    else if (errors.principalPesos) principalRef.current?.focus();
    else if (errors.termMonths) termRef.current?.focus();
    else if (errors.issuedOn) issuedOnRef.current?.focus();
    else if (errors.attendance) attendanceRef.current?.focus();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const nextErrors: FieldErrors = {};
    if (mode === 'request' && !selectedRequest) {
      nextErrors.requestId = 'Select an approved loan request.';
    }
    if (mode === 'exception' && !exceptionReason.trim()) {
      nextErrors.exceptionReason = 'Enter an exception reason.';
    }
    if (!memberId) {
      nextErrors.memberId = 'Select a member.';
    }

    let principalCentavos: number | null = null;
    try {
      principalCentavos = pesosToCentavos(principalPesos);
      if (principalCentavos <= 0) principalCentavos = null;
    } catch {
      principalCentavos = null;
    }
    if (principalCentavos === null) {
      nextErrors.principalPesos =
        principalPesos.trim() === ''
          ? 'Enter the loan amount.'
          : 'Enter a valid loan amount with up to 2 decimal places.';
    }

    const trimmedTerm = termMonths.trim();
    if (!trimmedTerm) {
      nextErrors.termMonths = 'Enter the term in months.';
    } else if (!/^\d+$/.test(trimmedTerm)) {
      nextErrors.termMonths = 'Enter a whole number of months.';
    } else {
      const term = Number(trimmedTerm);
      if (
        term < LOAN_INSTALLMENT_INTERVAL_MONTHS ||
        term > 60 ||
        term % LOAN_INSTALLMENT_INTERVAL_MONTHS !== 0
      ) {
        nextErrors.termMonths = `Term must be a multiple of ${LOAN_INSTALLMENT_INTERVAL_MONTHS} months from 5 to 60.`;
      }
    }

    if (!issuedOn) {
      nextErrors.issuedOn = 'Select the date the loan is issued.';
    }

    if (preview && !preview.eligibility.ok) {
      nextErrors.principalPesos =
        preview.eligibility.code === 'EXCEEDS_MAX'
          ? `Exceeds maximum loan of ${formatCentavos(settings?.maxLoanCentavos ?? 0)}.`
          : preview.eligibility.code === 'INSUFFICIENT_FUNDS'
            ? `Exceeds available funds (${formatCentavos(availableFundsCentavos)}).`
            : preview.eligibility.message;
    }

    if (!attendance?.eligible) {
      nextErrors.attendance = attendance
        ? attendance.newMemberRequirement
          ? `New members must attend at least ${attendance.newMemberRequirement.requiredCount} meetings before borrowing: ${attendance.newMemberRequirement.qualifyingCount} attended so far.`
          : `Attendance requirement not met: ${attendance.qualifyingCount} of the last ${attendance.windowSize} meetings count toward attendance (needs at least ${attendance.requiredCount}).`
        : 'Attendance status is unavailable for this member. Refresh and try again.';
    }

    setError(null);
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      focusFirstError(nextErrors);
      return;
    }
    if (!preview) return;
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
        <form onSubmit={submit} className="stack" noValidate>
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
              onClick={() => {
                setMode('request');
                setFieldErrors((current) => ({ ...current, exceptionReason: undefined }));
              }}
            >
              From approved request
            </button>
            <button
              type="button"
              className={`chip ${mode === 'exception' ? 'chip-on' : ''}`}
              aria-pressed={mode === 'exception'}
              onClick={() => {
                setMode('exception');
                setFieldErrors((current) => ({ ...current, requestId: undefined }));
              }}
            >
              Exception
            </button>
          </div>

          {mode === 'request' ? (
            <label className="field">
              <span>Approved request *</span>
              <select
                ref={requestRef}
                value={requestId}
                onChange={(e) => {
                  setRequestId(e.target.value);
                  setFieldErrors((current) => ({ ...current, requestId: undefined }));
                }}
                aria-invalid={fieldErrors.requestId ? true : undefined}
                aria-describedby={fieldErrors.requestId ? `${formId}-request-error` : undefined}
                required
              >
                <option value="">Select an approved request…</option>
                {approvedRequests.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.requestNo} — {r.memberName} ({formatCentavos(r.loanAmountCentavos)},{' '}
                    {r.termMonths} mo)
                  </option>
                ))}
              </select>
              {fieldErrors.requestId ? (
                <span id={`${formId}-request-error`} className="field-error">
                  {fieldErrors.requestId}
                </span>
              ) : null}
            </label>
          ) : (
            <label className="field">
              <span>Exception reason *</span>
              <textarea
                ref={exceptionRef}
                value={exceptionReason}
                onChange={(e) => {
                  setExceptionReason(e.target.value);
                  setFieldErrors((current) => ({ ...current, exceptionReason: undefined }));
                }}
                maxLength={300}
                rows={2}
                placeholder="Why is this loan not tied to an approved request?"
                aria-invalid={fieldErrors.exceptionReason ? true : undefined}
                aria-describedby={
                  fieldErrors.exceptionReason ? `${formId}-exception-error` : undefined
                }
                required
              />
              {fieldErrors.exceptionReason ? (
                <span id={`${formId}-exception-error`} className="field-error">
                  {fieldErrors.exceptionReason}
                </span>
              ) : null}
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
              ref={memberRef}
              value={memberId}
              onChange={(e) => {
                setMemberId(e.target.value);
                setFieldErrors((current) => ({
                  ...current,
                  memberId: undefined,
                  attendance: undefined,
                }));
              }}
              disabled={requestLocked}
              aria-invalid={fieldErrors.memberId ? true : undefined}
              aria-describedby={fieldErrors.memberId ? `${formId}-member-error` : undefined}
              required
            >
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.memberNo} — {m.fullName}
                </option>
              ))}
            </select>
            {fieldErrors.memberId ? (
              <span id={`${formId}-member-error`} className="field-error">
                {fieldErrors.memberId}
              </span>
            ) : null}
          </label>

          {selectedMember ? (
            attendance ? (
              <>
                <AttendanceBreakdown summary={attendance} />
                {!attendance.eligible ? (
                  <div ref={attendanceRef} tabIndex={-1} className="banner banner-error" role="alert">
                    {attendance.newMemberRequirement
                      ? `New members must attend at least ${attendance.newMemberRequirement.requiredCount} meetings before borrowing; attended ${attendance.newMemberRequirement.qualifyingCount} so far.`
                      : `Needs at least ${attendance.requiredCount} of the last ${attendance.windowSize} meetings to borrow; currently ${attendance.qualifyingCount}.`}
                  </div>
                ) : null}
              </>
            ) : (
              <div ref={attendanceRef} tabIndex={-1} className="banner banner-error" role="alert">
                Attendance status is unavailable for this member. Close and refresh the page.
              </div>
            )
          ) : null}

          <div className="field-row">
            <label className="field">
              <span>Loan amount (₱) *</span>
              <input
                ref={principalRef}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={principalPesos}
                onChange={(e) => {
                  setPrincipalPesos(e.target.value);
                  setFieldErrors((current) => ({ ...current, principalPesos: undefined }));
                }}
                disabled={requestLocked}
                placeholder="2000.00"
                aria-invalid={fieldErrors.principalPesos ? true : undefined}
                aria-describedby={
                  fieldErrors.principalPesos ? `${formId}-principal-error` : undefined
                }
                required
                autoFocus
              />
              {fieldErrors.principalPesos ? (
                <span id={`${formId}-principal-error`} className="field-error">
                  {fieldErrors.principalPesos}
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
                disabled={requestLocked}
                aria-invalid={fieldErrors.termMonths ? true : undefined}
                aria-describedby={`${formId}-term-hint${fieldErrors.termMonths ? ` ${formId}-term-error` : ''}`}
                required
              />
              <span id={`${formId}-term-hint`} className="muted">
                Multiple of 5 months — payments due every 5 months.
              </span>
              {fieldErrors.termMonths ? (
                <span id={`${formId}-term-error`} className="field-error">
                  {fieldErrors.termMonths}
                </span>
              ) : null}
            </label>
          </div>

          <label className="field">
            <span>Date issued *</span>
            <input
              ref={issuedOnRef}
              type="date"
              value={issuedOn}
              onChange={(e) => {
                setIssuedOn(e.target.value);
                setFieldErrors((current) => ({ ...current, issuedOn: undefined }));
              }}
              aria-invalid={fieldErrors.issuedOn ? true : undefined}
              aria-describedby={fieldErrors.issuedOn ? `${formId}-issued-error` : undefined}
              required
            />
            {fieldErrors.issuedOn ? (
              <span id={`${formId}-issued-error`} className="field-error">
                {fieldErrors.issuedOn}
              </span>
            ) : null}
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
            aria-disabled={busy}
          >
            {busy ? 'Issuing loan…' : 'Issue loan'}
          </button>
        </form>
      )}
    </Modal>
  );
}
