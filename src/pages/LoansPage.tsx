import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import {
  canIssueLoan,
  canManageFinances,
  type Loan,
  type LoanRequest,
  type Member,
  type PaymentReceipt,
  type Settings,
} from '../../api/_shared/domain';
import ContributionModal from '../components/ContributionModal';
import LoanDetailModal from '../components/LoanDetailModal';
import NewLoanModal from '../components/NewLoanModal';
import PaymentModal from '../components/PaymentModal';
import ReceiptModal from '../components/ReceiptModal';
import Spinner from '../components/Spinner';

type LoanFilter = 'all' | 'active' | 'overdue' | 'fully_paid';

interface Summary {
  availableFundsCentavos: number;
  totalOutstandingCentavos: number;
  activeCount: number;
  overdueCount: number;
}

export default function LoansPage() {
  const { user } = useAuth();
  const canWrite = canManageFinances(user?.role);
  const canNewLoan = canIssueLoan(user?.role ?? '') || user?.role === 'super_admin';

  const [loans, setLoans] = useState<Loan[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [approvedRequests, setApprovedRequests] = useState<LoanRequest[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [summary, setSummary] = useState<Summary>({
    availableFundsCentavos: 0,
    totalOutstandingCentavos: 0,
    activeCount: 0,
    overdueCount: 0,
  });

  const [filter, setFilter] = useState<LoanFilter>('all');
  // Debounced term sent to the API; the input keeps the raw keystrokes.
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [summaryLoaded, setSummaryLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const [isNewLoanModalOpen, setIsNewLoanModalOpen] = useState(false);
  const [isContributionModalOpen, setIsContributionModalOpen] = useState(false);
  const [detailLoanId, setDetailLoanId] = useState<string | null>(null);
  const [payingLoan, setPayingLoan] = useState<Loan | null>(null);
  const [receipt, setReceipt] = useState<PaymentReceipt | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(t);
  }, [flash]);

  const loadLoans = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (filter === 'active' || filter === 'fully_paid') qs.set('status', filter);
      if (filter === 'overdue') qs.set('overdue', '1');
      const data = await api<{
        loans: Loan[];
        summary: Summary;
        settings: Settings | null;
      }>(`/api/loans?${qs}`);
      if (seq !== requestSeq.current) return;
      setLoans(data.loans);
      setSummary(data.summary);
      setSettings(data.settings);
      setSummaryLoaded(true);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err instanceof ApiError ? err.message : 'Failed to load loans.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [debouncedSearch, filter]);

  const loadMembers = useCallback(async () => {
    if (!canWrite) return;
    setMembersError(null);
    try {
      const data = await api<{ members: Member[] }>('/api/members?status=active&limit=200');
      setMembers(data.members);
      setMembersError(null);
    } catch (err) {
      setMembersError(
        err instanceof ApiError ? err.message : 'Could not load active members. Please try again.',
      );
    }
  }, [canWrite]);

  const loadApprovedRequests = useCallback(async () => {
    if (!canNewLoan) {
      setApprovedRequests([]);
      return;
    }
    try {
      const data = await api<{ requests: LoanRequest[] }>(
        '/api/loan-requests?status=APPROVED&scope=all',
      );
      setApprovedRequests(data.requests);
    } catch {
      setApprovedRequests([]);
    }
  }, [canNewLoan]);

  useEffect(() => {
    void loadLoans();
  }, [loadLoans]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    void loadApprovedRequests();
  }, [loadApprovedRequests]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Loans</h1>
          <p className="page-sub">
            {loading && loans.length === 0
              ? 'Loading…'
              : error && loans.length === 0
                ? 'Could not load loans'
                : `${loans.length} loan${loans.length === 1 ? '' : 's'}`}
          </p>
        </div>
        {canNewLoan ? (
          <div className="btn-row">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setIsContributionModalOpen(true)}
            >
              + Add funds
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setIsNewLoanModalOpen(true)}
            >
              + New loan
            </button>
          </div>
        ) : null}
      </div>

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
            onClick={() => void loadLoans()}
          >
            Retry
          </button>
        </div>
      ) : null}

      {canWrite && membersError ? (
        <div className="banner banner-error" role="alert">
          <span>Active members could not be loaded: {membersError}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void loadMembers()}
          >
            Retry
          </button>
        </div>
      ) : null}

      <div className="stat-grid" aria-busy={!summaryLoaded}>
        <div className="stat-card">
          <span>Available funds</span>
          <strong>
            {summaryLoaded ? formatCentavos(summary.availableFundsCentavos) : '—'}
          </strong>
        </div>
        <div className="stat-card">
          <span>Outstanding balance</span>
          <strong>
            {summaryLoaded ? formatCentavos(summary.totalOutstandingCentavos) : '—'}
          </strong>
        </div>
        <div className="stat-card">
          <span>Active loans</span>
          <strong>{summaryLoaded ? summary.activeCount : '—'}</strong>
        </div>
        <div className="stat-card">
          <span>Overdue</span>
          <strong className={summaryLoaded && summary.overdueCount > 0 ? 'text-red' : undefined}>
            {summaryLoaded ? summary.overdueCount : '—'}
          </strong>
        </div>
      </div>

      <div className="toolbar">
        <div className="search">
          <svg aria-hidden viewBox="0 0 24 24" width="16" height="16">
            <path
              d="M10 4a6 6 0 1 0 3.6 10.8l4.3 4.3 1.4-1.4-4.3-4.3A6 6 0 0 0 10 4Zm0 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z"
              fill="currentColor"
            />
          </svg>
          <input
            type="search"
            placeholder="Search loan no., member name or member no."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search loans"
          />
        </div>
        <div className="chips" role="group" aria-label="Filter loans">
          {(
            [
              { value: 'all', label: 'All' },
              { value: 'active', label: 'Active' },
              { value: 'overdue', label: 'Overdue' },
              { value: 'fully_paid', label: 'Fully paid' },
            ] as const
          ).map((f) => (
            <button
              key={f.value}
              type="button"
              className={`chip ${filter === f.value ? 'chip-on' : ''}`}
              onClick={() => setFilter(f.value)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {loading && loans.length === 0 ? (
        <div className="card center" aria-busy="true">
          <Spinner label="Loading loans…" />
        </div>
      ) : error && loans.length === 0 ? null : loans.length === 0 ? (
        <div className="card empty">
          <p>
            {debouncedSearch || filter !== 'all'
              ? 'No loans match your search or filter.'
              : 'No loans issued yet.'}
          </p>
          {debouncedSearch || filter !== 'all' ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setSearch('');
                setDebouncedSearch('');
                setFilter('all');
              }}
            >
              Clear search and filters
            </button>
          ) : canNewLoan ? (
            <p className="muted">
              Record fund contributions first, then issue a loan to an active member.
            </p>
          ) : null}
        </div>
      ) : (
        <>
          {loading ? (
            <p className="loading-note" role="status">
              Refreshing loans…
            </p>
          ) : null}
          <ul className="member-list" aria-busy={loading}>
          {loans.map((loan) => {
            const remaining =
              loan.totalOutstandingCentavos ??
              loan.outstandingPrincipalCentavos +
                loan.outstandingInterestCentavos +
                loan.outstandingPenaltyCentavos;
            return (
              <li key={loan.id}>
                <div
                  className="member-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => setDetailLoanId(loan.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setDetailLoanId(loan.id);
                    }
                  }}
                >
                  <div className="member-main">
                    <span className="m-no">{loan.loanNo}</span>
                    <h3>{loan.memberName}</h3>
                    <p className="m-meta">
                      {formatCentavos(loan.principalCentavos)} principal · {loan.interestRatePct}%
                      {' · '}
                      {loan.termMonths} mo
                      {loan.nextDueOn ? ` · next due ${formatDate(loan.nextDueOn)}` : ''}
                    </p>
                    {loan.loanRequestId ? (
                      <p className="m-meta">From request {loan.loanRequestNo ?? '—'}</p>
                    ) : loan.exceptionReason ? (
                      <p className="m-meta" title={loan.exceptionReason}>
                        Exception — no approved request
                      </p>
                    ) : null}
                  </div>
                  <div className="member-side loan-side">
                    <strong className="loan-balance">{formatCentavos(remaining)}</strong>
                    {loan.isOverdue ? (
                      <span className="pill pill-red">Overdue</span>
                    ) : (
                      <span
                        className={`pill ${loan.status === 'fully_paid' ? 'pill-green' : 'pill-teal'}`}
                      >
                        {loan.status === 'fully_paid' ? 'Paid' : loan.status}
                      </span>
                    )}
                    <span className="chevron" aria-hidden>
                      ›
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        </>
      )}

      {isContributionModalOpen ? (
        <ContributionModal
          members={members}
          onClose={() => setIsContributionModalOpen(false)}
          onSaved={(message) => {
            setIsContributionModalOpen(false);
            setFlash(message);
            void loadLoans();
          }}
        />
      ) : null}

      {isNewLoanModalOpen ? (
        <NewLoanModal
          members={members}
          settings={settings}
          availableFundsCentavos={summary.availableFundsCentavos}
          approvedRequests={approvedRequests}
          onClose={() => setIsNewLoanModalOpen(false)}
          onSaved={(_loan, message) => {
            setIsNewLoanModalOpen(false);
            setFlash(message);
            void loadLoans();
            void loadApprovedRequests();
          }}
        />
      ) : null}

      {detailLoanId ? (
        <LoanDetailModal
          loanId={detailLoanId}
          onClose={() => setDetailLoanId(null)}
          onRecordPayment={(loan) => {
            setDetailLoanId(null);
            setPayingLoan(loan);
          }}
          onViewReceipt={(r) => {
            setDetailLoanId(null);
            setReceipt(r);
          }}
        />
      ) : null}

      {payingLoan ? (
        <PaymentModal
          loan={payingLoan}
          onClose={() => setPayingLoan(null)}
          onPaid={(r) => {
            setPayingLoan(null);
            setReceipt(r);
            setFlash(`Payment ${r.paymentNo} recorded (${formatCentavos(r.amountCentavos)}).`);
            void loadLoans();
          }}
        />
      ) : null}

      {receipt ? <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)} /> : null}
    </div>
  );
}
