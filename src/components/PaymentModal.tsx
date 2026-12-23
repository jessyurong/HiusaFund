import { useRef, useState, type FormEvent } from 'react';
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
  const submittingRef = useRef(false);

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
    if (amountInvalid) {
      setError('Enter a valid payment amount with up to 2 decimal places.');
      return;
    }
    if (overpaid) {
      setError(`Payment exceeds remaining balance of ${formatCentavos(remainingCentavos)}.`);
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

      <form onSubmit={submit} className="stack">
        <div className="field-row">
          <label className="field">
            <span>Amount paid (₱) *</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              value={amountPesos}
              onChange={(e) => setAmountPesos(e.target.value)}
              placeholder="Partial allowed"
              required
              autoFocus
            />
          </label>
          <label className="field">
            <span>Date received *</span>
            <input
              type="date"
              value={receivedOn}
              onChange={(e) => setReceivedOn(e.target.value)}
              required
            />
          </label>
        </div>

        {amountInvalid ? (
          <div className="banner banner-error" role="alert">
            Enter a valid amount with up to 2 decimal places (e.g. 500 or 500.50).
          </div>
        ) : null}

        {overpaid ? (
          <div className="banner banner-error" role="alert">
            Overpayment blocked — maximum allowed is {formatCentavos(remainingCentavos)}.
          </div>
        ) : null}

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
          disabled={busy || overpaid || amountInvalid}
        >
          {busy ? 'Recording…' : 'Record payment'}
        </button>
      </form>
    </Modal>
  );
}
