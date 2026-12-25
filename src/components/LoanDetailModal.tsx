import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatDateTime } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import { computePatronageCentavos } from '../../api/_shared/finance';
import { canManageFinances, type Loan, type LoanScheduleItem, type Payment, type PaymentReceipt } from '../../api/_shared/domain';
import Modal from './Modal';
import Spinner from './Spinner';

interface LoanPatronage {
  distributionNo: string;
  amountCentavos: number;
  distributedOn: string;
  method: string;
  reference: string | null;
  note: string | null;
  source: 'manual' | 'loan_completion';
  patronageRatePct: number | null;
  interestBaseCentavos: number | null;
  onTime: boolean | null;
  voidedAt: string | null;
  createdAt: string;
}

interface Props {
  loanId: string;
  onClose: () => void;
  onRecordPayment: (loan: Loan) => void;
  onViewReceipt: (receipt: PaymentReceipt) => void;
}

export default function LoanDetailModal({
  loanId,
  onClose,
  onRecordPayment,
  onViewReceipt,
}: Props) {
  const { user } = useAuth();
  const canWrite = canManageFinances(user?.role);

  const [loan, setLoan] = useState<Loan | null>(null);
  const [schedule, setSchedule] = useState<LoanScheduleItem[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [patronage, setPatronage] = useState<LoanPatronage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [receiptBusy, setReceiptBusy] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const data = await api<{
        loan: Loan;
        schedule: LoanScheduleItem[];
        payments: Payment[];
        patronage: LoanPatronage | null;
      }>(`/api/loans/${loanId}`);
      if (seq !== requestSeq.current) return;
      setLoan(data.loan);
      setSchedule(data.schedule);
      setPayments(data.payments);
      setPatronage(data.patronage ?? null);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err instanceof ApiError ? err.message : 'Failed to load loan details.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [loanId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openReceipt = async (paymentId: string) => {
    if (receiptBusy !== null) return;
    setReceiptBusy(paymentId);
    try {
      const data = await api<{ receipt: PaymentReceipt }>(`/api/payments/${paymentId}`);
      onViewReceipt(data.receipt);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load receipt.');
    } finally {
      setReceiptBusy(null);
    }
  };

  const remaining =
    loan?.totalOutstandingCentavos ??
    (loan
      ? loan.outstandingPrincipalCentavos +
        loan.outstandingInterestCentavos +
        loan.outstandingPenaltyCentavos
      : 0);

  return (
    <Modal title={loan ? `Loan ${loan.loanNo}` : 'Loan details'} onClose={onClose}>
      {error && loan ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}

      {loading && !loan ? (
        <div
          className="card center"
          style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }}
          role="status"
          aria-busy="true"
        >
          <Spinner label="Loading loan details…" />
          <p className="loading-note">Loading loan details…</p>
        </div>
      ) : !loan && error ? (
        <div className="card empty" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="btn btn-ghost"
            aria-disabled={loading}
            onClick={() => {
              if (!loading) void load();
            }}
          >
            Retry
          </button>
        </div>
      ) : loan ? (
        <div className="stack">
          <div className="loan-detail-head">
            <div>
              <strong>{loan.memberName}</strong>
              <span className="muted mono"> {loan.memberNo}</span>
              {loan.purpose ? <p className="muted">{loan.purpose}</p> : null}
            </div>
            <div className="member-side">
              {loan.isOverdue ? (
                <span className="pill pill-red">Overdue</span>
              ) : (
                <span
                  className={`pill ${loan.status === 'fully_paid' ? 'pill-green' : 'pill-teal'}`}
                >
                  {loan.status === 'fully_paid' ? 'Fully paid' : loan.status}
                </span>
              )}
            </div>
          </div>

          <div className="stat-grid stat-grid-compact">
            <div className="stat-card">
              <span>Principal</span>
              <strong>{formatCentavos(loan.principalCentavos)}</strong>
            </div>
            <div className="stat-card">
              <span>Interest ({loan.interestRatePct}%)</span>
              <strong>{formatCentavos(loan.interestCentavos)}</strong>
            </div>
            <div className="stat-card">
              <span>Total paid</span>
              <strong>{formatCentavos(loan.totalPaidCentavos)}</strong>
            </div>
            <div className="stat-card">
              <span>Remaining</span>
              <strong>{formatCentavos(remaining)}</strong>
            </div>
          </div>

          <dl className="kv" style={{ marginTop: 12 }}>
            <dt>Source</dt>
            <dd>
              {loan.loanRequestId ? (
                <>From request {loan.loanRequestNo ?? '—'}</>
              ) : loan.exceptionReason ? (
                <>Exception — no approved request: {loan.exceptionReason}</>
              ) : (
                <>Legacy / unlinked</>
              )}
            </dd>
            <dt>Issued by</dt>
            <dd>
              {loan.issuedByName ?? '—'}
              {loan.issuedAt ? ` · ${formatDateTime(loan.issuedAt)}` : ''}
            </dd>
            <dt>Patronage</dt>
            <dd>
              {patronage ? (
                <>
                  <strong>{formatCentavos(patronage.amountCentavos)} cash</strong>
                  {patronage.patronageRatePct !== null
                    ? ` (${patronage.patronageRatePct}% of ${formatCentavos(patronage.interestBaseCentavos ?? 0)} interest)`
                    : ''}
                  {' · '}
                  {patronage.onTime === null
                    ? 'Manual distribution'
                    : patronage.onTime
                      ? 'Paid before due date'
                      : 'Paid on/after due date'}
                  {' · '}
                  {formatDate(patronage.distributedOn)}
                  <br />
                  <span className="muted">
                    {patronage.distributionNo}
                    {patronage.reference ? ` · ${patronage.reference}` : ''}
                  </span>
                </>
              ) : loan.interestCentavos > 0 ? (
                loan.status === 'fully_paid' ? (
                  <span className="muted">No patronage payout recorded for this loan.</span>
                ) : (
                  <span className="muted">
                    Cash refund if fully paid before{' '}
                    {loan.maturityOn ?? schedule[schedule.length - 1]?.dueOn ?? '—'}: 50% ={' '}
                    {formatCentavos(computePatronageCentavos(loan.interestCentavos, true))} · on/after
                    due date: 25% ={' '}
                    {formatCentavos(computePatronageCentavos(loan.interestCentavos, false))}
                  </span>
                )
              ) : (
                <span className="muted">No interest — no patronage.</span>
              )}
            </dd>
          </dl>

          {canWrite && loan.status === 'active' && remaining > 0 ? (
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => onRecordPayment(loan)}
            >
              Record payment
            </button>
          ) : null}

          <div className="activity">
            <h3>
              Installment schedule ({schedule.length} payment{schedule.length === 1 ? '' : 's'} ·{' '}
              {loan.termMonths} mo)
            </h3>
            <div className="table-wrap">
              <table className="schedule-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Due</th>
                    <th>Principal</th>
                    <th>Interest</th>
                    <th>Paid</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {schedule.map((item) => (
                    <tr key={item.id}>
                      <td>{item.installmentNo}</td>
                      <td>{formatDate(item.dueOn)}</td>
                      <td>{formatCentavos(item.principalCentavos)}</td>
                      <td>{formatCentavos(item.interestCentavos)}</td>
                      <td>{formatCentavos(item.totalPaidCentavos)}</td>
                      <td>
                        <span
                          className={`badge ${
                            item.status === 'paid'
                              ? 'badge-green'
                              : item.status === 'overdue'
                                ? 'badge-red'
                                : item.status === 'partial'
                                  ? 'badge-blue'
                                  : 'badge-gray'
                          }`}
                        >
                          {item.status === 'overdue'
                            ? `Overdue (${item.overdueDays}d)`
                            : item.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="activity">
            <h3>Payments ({payments.length})</h3>
            {payments.length === 0 ? (
              <p className="muted">No payments recorded yet.</p>
            ) : (
              <ul>
                {payments.map((p) => (
                  <li key={p.id} className="payment-row">
                    <div>
                      <strong className="mono">{p.paymentNo}</strong>
                      <span className="muted"> · {formatDate(p.receivedOn)}</span>
                      <div className="muted">
                        {formatCentavos(p.amountCentavos)} ({p.method})
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-disabled={receiptBusy !== null}
                      aria-busy={receiptBusy === p.id}
                      onClick={() => void openReceipt(p.id)}
                    >
                      {receiptBusy === p.id ? 'Loading…' : 'Receipt'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
