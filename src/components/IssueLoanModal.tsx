import { useMemo, useState } from 'react';
import { formatDate } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import { manilaToday } from '../../api/_shared/dates';
import type { Loan, LoanRequest } from '../../api/_shared/domain';
import Modal from './Modal';

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export default function IssueLoanModal({
  request,
  onClose,
  onIssued,
}: {
  request: LoanRequest;
  onClose: () => void;
  onIssued: (loan: Loan) => void;
}) {
  const [issuedOn, setIssuedOn] = useState(manilaToday());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKey = useMemo(
    () => `issue-${request.id}-${manilaToday()}`,
    [request.id],
  );

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const principalPesos = Math.round(request.loanAmountCentavos / 100) / 100;
      const res = await fetch('/api/loans', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({
          memberId: request.memberId,
          principalPesos,
          termMonths: request.termMonths,
          issuedOn,
          purpose: request.purpose,
          loanRequestId: request.id,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { loan?: Loan; error?: string }
        | null;
      if (!res.ok || !data?.loan) {
        throw new Error(data?.error ?? 'Could not issue the loan.');
      }
      onIssued(data.loan);
    } catch (err) {
      setError(errorText(err, 'Could not issue the loan.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Issue loan ${request.requestNo}`}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            aria-disabled={busy}
            onClick={() => void submit()}
          >
            {busy ? 'Issuing…' : 'Issue loan'}
          </button>
        </>
      }
    >
      <dl className="kv">
        <dt>Member</dt>
        <dd>
          {request.memberName}
          <br />
          <span className="muted mono loan-request-id">{request.memberNo}</span>
        </dd>
        <dt>Approved amount</dt>
        <dd>{formatCentavos(request.loanAmountCentavos)}</dd>
        <dt>Term</dt>
        <dd>
          {request.termMonths} month{request.termMonths === 1 ? '' : 's'}
          {request.termMonths % 5 === 0 ? ' · payments every 5 months' : ''}
        </dd>
        <dt>Purpose</dt>
        <dd>{request.purpose}</dd>
        <dt>Approved by</dt>
        <dd>
          {request.approverName ?? '—'}
          <br />
          <span className="muted">
            {request.approvedOn ? formatDate(request.approvedOn) : '—'}
          </span>
        </dd>
        <dt>Date issued</dt>
        <dd>
          <input
            type="date"
            value={issuedOn}
            onChange={(e) => setIssuedOn(e.target.value)}
            max={manilaToday()}
            required
          />
        </dd>
      </dl>

      <p className="loan-request-hint">
        Terms are locked to the approved request. Attendance, maximum loan, and available
        funds are checked again at issuance.
      </p>

      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
    </Modal>
  );
}