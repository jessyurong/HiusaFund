import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { manilaToday } from '../../api/_shared/dates';
import { formatCentavos } from '../../api/_shared/money';
import { INCOME_CATEGORIES, type IncomeCategory } from '../../api/_shared/accounts';
import type { Contribution, Member, PaymentMethod } from '../../api/_shared/domain';
import Modal from './Modal';

interface Props {
  members: Member[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

export default function ContributionModal({ members, onClose, onSaved }: Props) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [category, setCategory] = useState<IncomeCategory>('monthly_dues');
  const [memberId, setMemberId] = useState(members[0]?.id ?? '');
  const [payerName, setPayerName] = useState('');
  const [amountPesos, setAmountPesos] = useState('');
  const [receivedOn, setReceivedOn] = useState(manilaToday());
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    submittingRef.current = true;
    setBusy(true);
    try {
      const data = await api<{ contribution: Contribution }>('/api/contributions', {
        method: 'POST',
        body: {
          category,
          memberId: memberId || undefined,
          payerName: memberId ? undefined : payerName,
          note,
          amountPesos,
          receivedOn,
          method,
          reference,
          idempotencyKey,
        },
      });
      onSaved(
        `Recorded ${formatCentavos(data.contribution.amountCentavos)} (${data.contribution.contributionNo}).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record funds.');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title="Record income received" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}

      <form onSubmit={submit} className="stack">
        <label className="field">
          <span>Income category *</span>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as IncomeCategory)}
            required
          >
            {INCOME_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Member</span>
          <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
            <option value="">General fund / non-member</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.memberNo} — {m.fullName}
              </option>
            ))}
          </select>
        </label>

        {memberId === '' ? (
          <label className="field">
            <span>Paid by</span>
            <input
              value={payerName}
              onChange={(e) => setPayerName(e.target.value)}
              placeholder="e.g. General fund donors"
              maxLength={160}
            />
          </label>
        ) : null}

        <div className="field-row">
          <label className="field">
            <span>Amount (₱) *</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              value={amountPesos}
              onChange={(e) => setAmountPesos(e.target.value)}
              placeholder="1000.00"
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

        <label className="field">
          <span>Note</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional — e.g. additional donation recorded late"
            maxLength={300}
          />
        </label>

        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy ? 'Recording…' : 'Record income'}
        </button>
      </form>
    </Modal>
  );
}
