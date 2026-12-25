import { useId, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { manilaToday } from '../../api/_shared/dates';
import { formatCentavos, pesosToCentavos } from '../../api/_shared/money';
import type { Loan, PaymentMethod, PaymentReceipt } from '../../api/_shared/domain';
import Modal from './Modal';

interface Props {
  loan: Loan;
  onClose: () => void;
  onPaid: (receipt: PaymentReceipt) => void;
}

export default function PaymentModal({ loan, onClose, onPaid }: Props) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const remainingCentavos =
    loan.totalOutstandingCentavos ??
    loan.outstandingPrincipalCentavos +
      loan.outstandingInterestCentavos +
      loan.outstandingPenaltyCentavos;
  const nextDueCentavos = loan.nextDueCentavos ?? 0;

  const [amountPesos, setAmountPesos] = useState('');
  const [receivedOn, setReceivedOn] = useState(manilaToday());
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ amount?: string; receivedOn?: string }>({});
  const submittingRef = useRef(false);
  const formId = useId();
  const amountRef = useRef<HTMLInputElement>(null);
  const receivedOnRef = useRef<HTMLInputElement>(null);

  const trimmedAmount = amountPesos.trim();
  let parsedCentavos = 0;
  let amountInvalid = false;
  if (trimmedAmount !== '') {
    try {
      parsedCentavos = pesosToCentavos(amountPesos);
      if (parsedCentavos <= 0) amountInvalid = true;
    } catch {
      amountInvalid = true;
    }
  }
  const overpaid = !amountInvalid && parsedCentavos > remainingCentavos;

  const setFromCentavos = (c: number) => {
    setAmountPesos((c / 100).toFixed(2));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);

    const nextErrors: { amount?: string; receivedOn?: string } = {};
    if (trimmedAmount === '') {
      nextErrors.amount = 'Enter the payment amount.';
    } else if (amountInvalid) {
      nextErrors.amount = 'Enter a valid payment amount with up to 2 decimal places.';
    } else if (overpaid) {
      nextErrors.amount = `Payment exceeds remaining balance of ${formatCentavos(remainingCentavos)}.`;
    }
    if (!receivedOn) {
      nextErrors.receivedOn = 'Select the date the payment was received.';
    }

    setFieldErrors(nextErrors);
    if (nextErrors.amount) {
      amountRef.current?.focus();
      return;
    }
    if (nextErrors.receivedOn) {
      receivedOnRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setBusy(true);
    try {
      const data = await api<{ receipt: PaymentReceipt }>('/api/payments', {
        method: 'POST',
        body: {
          loanId: loan.id,
          amountPesos,
          receivedOn,
          method,
          reference,
          idempotencyKey,
        },
      });
      onPaid(data.receipt);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record payment.');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title={`Record payment · ${loan.loanNo}`} onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="loan-limits">
        <span>
          Borrower: <strong>{loan.memberName}</strong>
        </span>
        <span>
          Remaining balance: <strong>{formatCentavos(remainingCentavos)}</strong>
        </span>
      </div>

      <div className="chips">
        {nextDueCentavos > 0 && nextDueCentavos < remainingCentavos ? (
          <button
            type="button"
            className="chip"
            onClick={() => setFromCentavos(nextDueCentavos)}
          >
            Next due ({formatCentavos(nextDueCentavos)})
          </button>
        ) : null}
        <button
          type="button"
          className="chip"
          onClick={() => setFromCentavos(remainingCentavos)}
        >
          Full balance ({formatCentavos(remainingCentavos)})
        </button>
      </div>

      <form onSubmit={submit} className="stack" noValidate>
        <div className="field-row">
          <label className="field">
            <span>Amount paid (₱) *</span>
            <input
              ref={amountRef}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={amountPesos}
              onChange={(e) => {
                setAmountPesos(e.target.value);
                setFieldErrors((current) => ({ ...current, amount: undefined }));
              }}
              placeholder="Partial allowed"
              aria-invalid={fieldErrors.amount ? true : undefined}
              aria-describedby={fieldErrors.amount ? `${formId}-amount-error` : undefined}
              required
              autoFocus
            />
            {fieldErrors.amount ? (
              <span id={`${formId}-amount-error`} className="field-error">
                {fieldErrors.amount}
              </span>
            ) : null}
          </label>
          <label className="field">
            <span>Date received *</span>
            <input
              ref={receivedOnRef}
              type="date"
              value={receivedOn}
              onChange={(e) => {
                setReceivedOn(e.target.value);
                setFieldErrors((current) => ({ ...current, receivedOn: undefined }));
              }}
              aria-invalid={fieldErrors.receivedOn ? true : undefined}
              aria-describedby={fieldErrors.receivedOn ? `${formId}-received-error` : undefined}
              required
            />
            {fieldErrors.receivedOn ? (
              <span id={`${formId}-received-error`} className="field-error">
                {fieldErrors.receivedOn}
              </span>
            ) : null}
          </label>
        </div>

        <div className="field-row">
          <label className="field">
            <span>Method</span>
            <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              <option value="cash">Cash</option>
              <option value="gcash">GCash</option>
              <option value="bank">Bank transfer</option>
            </select>
          </label>
          <label className="field">
            <span>Reference</span>
            <input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="Optional"
              maxLength={120}
            />
          </label>
        </div>

        <button
          type="submit"
          className="btn btn-primary btn-block"
          aria-disabled={busy}
        >
          {busy ? 'Recording…' : 'Record payment'}
        </button>
      </form>
    </Modal>
  );
}
