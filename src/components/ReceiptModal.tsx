import { formatDate, formatDateTime } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import type { PaymentReceipt } from '../../api/_shared/domain';
import Modal from './Modal';

interface Props {
  receipt: PaymentReceipt;
  onClose: () => void;
}

export default function ReceiptModal({ receipt, onClose }: Props) {
  return (
    <Modal
      title="Payment receipt"
      onClose={onClose}
      footer={
        <div className="receipt-actions">
          <button type="button" className="btn btn-primary" onClick={() => window.print()}>
            Print receipt
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Done
          </button>
        </div>
      }
    >
      <div className="receipt printable-receipt">
        <div className="receipt-head">
          <span className="brand-mark" aria-hidden>
            <img src="/hiusafund-mark.png" alt="" width={34} height={34} />
          </span>
          <div>
            <h3>Hiusa Fund</h3>
            <p className="muted">Purok Livelihood Revolving Fund</p>
          </div>
        </div>

        <div className="receipt-no">
          <span>Official Receipt</span>
          <strong className="mono">{receipt.paymentNo}</strong>
        </div>

        <dl className="kv">
          <dt>Date paid</dt>
          <dd>{formatDate(receipt.receivedOn)}</dd>
          <dt>Recorded</dt>
          <dd>{formatDateTime(receipt.createdAt)}</dd>
          <dt>Member</dt>
          <dd>
            {receipt.memberName} <span className="muted mono">({receipt.memberNo})</span>
          </dd>
          <dt>Loan no.</dt>
          <dd className="mono">{receipt.loanNo}</dd>
          <dt>Method</dt>
          <dd style={{ textTransform: 'capitalize' }}>
            {receipt.method}
            {receipt.reference ? ` · ${receipt.reference}` : ''}
          </dd>
        </dl>

        <div className="receipt-amount">
          <span>Amount received</span>
          <strong>{formatCentavos(receipt.amountCentavos)}</strong>
        </div>

        <div className="receipt-breakdown">
          <h4>Allocation</h4>
          <dl className="kv">
            <dt>Principal</dt>
            <dd>{formatCentavos(receipt.allocation.principal)}</dd>
            <dt>Interest</dt>
            <dd>{formatCentavos(receipt.allocation.interest)}</dd>
            {receipt.allocation.penalty > 0 ? (
              <>
                <dt>Penalty</dt>
                <dd>{formatCentavos(receipt.allocation.penalty)}</dd>
              </>
            ) : null}
          </dl>
        </div>

        <div className="receipt-breakdown">
          <dl className="kv">
            <dt>Total paid to date</dt>
            <dd>{formatCentavos(receipt.loanTotalPaidAfterCentavos)}</dd>
            <dt>Remaining balance</dt>
            <dd>
              <strong>{formatCentavos(receipt.loanRemainingBalanceAfterCentavos)}</strong>
            </dd>
          </dl>
        </div>

        <div className="receipt-foot muted">
          <span>Received by: {receipt.receivedByName}</span>
          <span>Keep this receipt for your records.</span>
        </div>
      </div>
    </Modal>
  );
}
