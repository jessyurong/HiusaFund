import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import { manilaToday } from '../../api/_shared/dates';
import {
  INCOME_CATEGORIES,
  incomeCategoryLabel,
  type CollectibleCategory,
} from '../../api/_shared/accounts';
import {
  canManageFinances,
  type Collectible,
  Contribution,
  Expense,
  Member,
  OpeningBalance,
  PatronageDistribution,
  PaymentMethod,
} from '../../api/_shared/domain';
import ContributionModal from '../components/ContributionModal';
import FinanceHistoryDrawer from '../components/FinanceHistoryDrawer';
import Modal from '../components/Modal';
import Spinner from '../components/Spinner';

type Tab = 'income' | 'expenses' | 'patronage' | 'collectibles' | 'opening';

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: 'income', label: 'Income' },
  { value: 'expenses', label: 'Expenses' },
  { value: 'patronage', label: 'Patronage' },
  { value: 'collectibles', label: 'Collectibles' },
  { value: 'opening', label: 'Opening' },
];

const SOURCE_LABELS: Record<NonNullable<Collectible['source']>, string> = {
  manual: 'Manual',
  membership_fee: 'Membership fee',
  monthly_dues: 'Monthly dues',
  absence_penalty: 'Absence penalty',
};

const COLLECTIBLE_STATUS_META: Record<
  Collectible['status'],
  { label: string; tone: string }
> = {
  open: { label: 'Unpaid', tone: 'pill-amber' },
  partial: { label: 'Partial', tone: 'pill-blue' },
  paid: { label: 'Paid', tone: 'pill-green' },
};

const EXPENSE_SUGGESTIONS = [
  'Livelihood supplies',
  'Meals & snacks',
  'Transport & logistics',
  'Repairs & maintenance',
  'Office supplies',
  'Utilities',
  'Other',
];

function methodLabel(method: PaymentMethod): string {
  if (method === 'gcash') return 'GCash';
  if (method === 'bank') return 'Bank transfer';
  return 'Cash';
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function useSubmitOnce() {
  const lock = useRef(false);
  return async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    try {
      await fn();
    } finally {
      lock.current = false;
    }
  };
}

/* ---------------------------------- Modals --------------------------------- */

function ExpenseModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [amountPesos, setAmountPesos] = useState('');
  const [paidOn, setPaidOn] = useState(manilaToday());
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [payee, setPayee] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const once = useSubmitOnce();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setBusy(true);
      setError(null);
      try {
        const data = await api<{ expense: Expense }>('/api/expenses', {
          method: 'POST',
          body: {
            category,
            description,
            amountPesos,
            paidOn,
            method,
            payee,
            reference,
            note,
            idempotencyKey,
          },
        });
        onSaved(
          `Recorded expense ${data.expense.expenseNo} — ${formatCentavos(data.expense.amountCentavos)}.`,
        );
      } catch (err) {
        setError(errorMessage(err, 'Could not record the expense.'));
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <Modal title="Record expense" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <form onSubmit={submit} className="stack">
        <label className="field">
          <span>Category *</span>
          <input
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            list="expense-category-suggestions"
            placeholder="e.g. Livelihood supplies"
            maxLength={80}
            required
            autoFocus
          />
          <datalist id="expense-category-suggestions">
            {EXPENSE_SUGGESTIONS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label className="field">
          <span>Description *</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What was bought or paid for"
            maxLength={300}
            required
          />
        </label>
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
              placeholder="0.00"
              required
            />
          </label>
          <label className="field">
            <span>Date paid *</span>
            <input
              type="date"
              value={paidOn}
              onChange={(e) => setPaidOn(e.target.value)}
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
            <span>Paid to</span>
            <input
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              placeholder="Optional"
              maxLength={120}
            />
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span>Reference</span>
            <input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="OR / receipt no."
              maxLength={120}
            />
          </label>
          <label className="field">
            <span>Note</span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional"
              maxLength={500}
            />
          </label>
        </div>
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy ? 'Recording…' : 'Record expense'}
        </button>
      </form>
    </Modal>
  );
}

function PatronageModal({
  members,
  onClose,
  onSaved,
}: {
  members: Member[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [memberId, setMemberId] = useState(members[0]?.id ?? '');
  const [amountPesos, setAmountPesos] = useState('');
  const [distributedOn, setDistributedOn] = useState(manilaToday());
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const once = useSubmitOnce();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setBusy(true);
      setError(null);
      try {
        const data = await api<{ distribution: PatronageDistribution }>('/api/patronage', {
          method: 'POST',
          body: { memberId, amountPesos, distributedOn, method, reference, note, idempotencyKey },
        });
        onSaved(
          `Recorded patronage ${data.distribution.distributionNo} — ${formatCentavos(data.distribution.amountCentavos)}.`,
        );
      } catch (err) {
        setError(errorMessage(err, 'Could not record the patronage distribution.'));
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <Modal title="Distribute patronage" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      {members.length === 0 ? (
        <p className="muted">Add a member first before distributing patronage.</p>
      ) : (
        <form onSubmit={submit} className="stack">
          <label className="field">
            <span>Member *</span>
            <select value={memberId} onChange={(e) => setMemberId(e.target.value)} required>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.memberNo} — {m.fullName}
                </option>
              ))}
            </select>
          </label>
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
                placeholder="0.00"
                required
                autoFocus
              />
            </label>
            <label className="field">
              <span>Date distributed *</span>
              <input
                type="date"
                value={distributedOn}
                onChange={(e) => setDistributedOn(e.target.value)}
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
              placeholder="Optional"
              maxLength={300}
            />
          </label>
          <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
            {busy ? 'Recording…' : 'Record patronage'}
          </button>
        </form>
      )}
    </Modal>
  );
}

function CollectibleModal({
  members,
  onClose,
  onSaved,
}: {
  members: Member[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [memberId, setMemberId] = useState(members[0]?.id ?? '');
  const [category, setCategory] = useState<CollectibleCategory>('monthly_dues');
  const [description, setDescription] = useState('');
  const [amountPesos, setAmountPesos] = useState('');
  const [chargedOn, setChargedOn] = useState(manilaToday());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const once = useSubmitOnce();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setBusy(true);
      setError(null);
      try {
        const data = await api<{ collectible: Collectible }>('/api/collectibles', {
          method: 'POST',
          body: { memberId, category, description, amountPesos, chargedOn, idempotencyKey },
        });
        onSaved(
          `Charged ${data.collectible.collectibleNo} — ${formatCentavos(data.collectible.amountCentavos)}.`,
        );
      } catch (err) {
        setError(errorMessage(err, 'Could not record the collectible.'));
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <Modal title="Charge a collectible" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      {members.length === 0 ? (
        <p className="muted">Add a member first before recording a collectible.</p>
      ) : (
        <form onSubmit={submit} className="stack">
          <label className="field">
            <span>Member *</span>
            <select value={memberId} onChange={(e) => setMemberId(e.target.value)} required>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.memberNo} — {m.fullName}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Category *</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as CollectibleCategory)}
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
            <span>Description *</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Monthly dues — March"
              maxLength={300}
              required
            />
          </label>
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
                placeholder="0.00"
                required
                autoFocus
              />
            </label>
            <label className="field">
              <span>Date charged *</span>
              <input
                type="date"
                value={chargedOn}
                onChange={(e) => setChargedOn(e.target.value)}
                required
              />
            </label>
          </div>
          <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
            {busy ? 'Recording…' : 'Record collectible'}
          </button>
        </form>
      )}
    </Modal>
  );
}

function MonthlyDuesModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [month, setMonth] = useState(manilaToday().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const once = useSubmitOnce();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setBusy(true);
      setError(null);
      try {
        const data = await api<{
          month: string;
          createdCount: number;
          skippedCount: number;
          totalChargedCentavos: number;
        }>('/api/collectibles/monthly-dues', {
          method: 'POST',
          body: { month },
        });
        onSaved(
          `Monthly dues for ${data.month}: charged ${data.createdCount} member(s) ${formatCentavos(
            data.totalChargedCentavos,
          )}${data.skippedCount > 0 ? `, skipped ${data.skippedCount} already charged` : ''}.`,
        );
      } catch (err) {
        setError(errorMessage(err, 'Could not charge monthly dues.'));
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <Modal title="Charge monthly dues" onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <p className="report-note" style={{ marginTop: 0 }}>
        Charges the configured monthly dues to every active member who has not yet been charged for
        the selected month. Uses the amount and due day from Settings.
      </p>
      <form onSubmit={submit} className="stack">
        <label className="field">
          <span>Month *</span>
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            required
          />
        </label>
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy ? 'Charging…' : 'Charge monthly dues'}
        </button>
      </form>
    </Modal>
  );
}

function CollectiblePayModal({
  collectible,
  onClose,
  onSaved,
}: {
  collectible: Collectible;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [amountPesos, setAmountPesos] = useState(
    collectible.balanceCentavos > 0 ? String(collectible.balanceCentavos / 100) : '',
  );
  const [receivedOn, setReceivedOn] = useState(manilaToday());
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const once = useSubmitOnce();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setBusy(true);
      setError(null);
      try {
        const data = await api<{ payment: { paymentNo: string; amountCentavos: number } }>(
          '/api/collectibles/pay',
          {
            method: 'POST',
            body: {
              collectibleId: collectible.id,
              amountPesos,
              receivedOn,
              method,
              reference,
              idempotencyKey,
            },
          },
        );
        onSaved(
          `Recorded payment ${data.payment.paymentNo} — ${formatCentavos(data.payment.amountCentavos)}.`,
        );
      } catch (err) {
        setError(errorMessage(err, 'Could not record the payment.'));
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <Modal title={`Receive payment — ${collectible.collectibleNo}`} onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <p className="report-note" style={{ marginTop: 0 }}>
        {collectible.memberNo} · {collectible.memberName} — balance{' '}
        {formatCentavos(collectible.balanceCentavos)}
      </p>
      <form onSubmit={submit} className="stack">
        <div className="field-row">
          <label className="field">
            <span>Amount (₱) *</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              max={collectible.balanceCentavos / 100}
              value={amountPesos}
              onChange={(e) => setAmountPesos(e.target.value)}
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
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy ? 'Recording…' : 'Record payment'}
        </button>
      </form>
    </Modal>
  );
}

/* ---------------------------------- Page ----------------------------------- */

export default function FinancesPage() {
  const { user } = useAuth();
  const canWrite = canManageFinances(user?.role);

  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const tab: Tab = TABS.some((t) => t.value === requestedTab) ? (requestedTab as Tab) : 'income';
  const setTab = (next: Tab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'income') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({
    income: null,
    expenses: null,
    patronage: null,
    collectibles: null,
    opening: null,
  });
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, value: Tab) => {
    const index = TABS.findIndex((t) => t.value === value);
    let nextIndex: number;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    else return;
    event.preventDefault();
    const next = TABS[nextIndex];
    setTab(next.value);
    tabRefs.current[next.value]?.focus();
  };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const [members, setMembers] = useState<Member[]>([]);
  const [contributions, setContributions] = useState<Contribution[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [distributions, setDistributions] = useState<PatronageDistribution[]>([]);
  const [collectibles, setCollectibles] = useState<Collectible[]>([]);
  const [collectibleSummary, setCollectibleSummary] = useState({
    outstandingCentavos: 0,
    collectibleCount: 0,
    openCount: 0,
  });
  const [opening, setOpening] = useState<OpeningBalance | null>(null);

  const [isIncomeModalOpen, setIsIncomeModalOpen] = useState(false);
  const [isExpenseModalOpen, setIsExpenseModalOpen] = useState(false);
  const [isPatronageModalOpen, setIsPatronageModalOpen] = useState(false);
  const [isCollectibleModalOpen, setIsCollectibleModalOpen] = useState(false);
  const [isMonthlyDuesModalOpen, setIsMonthlyDuesModalOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<Collectible | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [openingCash, setOpeningCash] = useState('');
  const [openingCollectibles, setOpeningCollectibles] = useState('');
  const [openingOn, setOpeningOn] = useState(manilaToday());
  const [openingNote, setOpeningNote] = useState('');
  const [openingBusy, setOpeningBusy] = useState(false);
  const [openingError, setOpeningError] = useState<string | null>(null);

  const [openingIdempotencyKey] = useState(() => crypto.randomUUID());
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(t);
  }, [flash]);

  const loadAll = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const [contribRes, expensesRes, patronageRes, collectiblesRes, openingRes, membersRes] =
        await Promise.all([
          api<{ contributions: Contribution[] }>('/api/contributions?limit=200'),
          api<{ expenses: Expense[] }>('/api/expenses?limit=200'),
          api<{ distributions: PatronageDistribution[] }>('/api/patronage?limit=200'),
          api<{
            collectibles: Collectible[];
            summary: { outstandingCentavos: number; collectibleCount: number; openCount: number };
          }>('/api/collectibles?limit=200'),
          api<{ opening: OpeningBalance | null }>('/api/fund/opening'),
          api<{ members: Member[] }>('/api/members?limit=200'),
        ]);
      if (seq !== requestSeq.current) return;
      setContributions(contribRes.contributions);
      setExpenses(expensesRes.expenses);
      setDistributions(patronageRes.distributions);
      setCollectibles(collectiblesRes.collectibles);
      setCollectibleSummary(collectiblesRes.summary);
      setOpening(openingRes.opening);
      setMembers(membersRes.members);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(err, 'Failed to load finances. Please try again.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const afterSaved = (message: string) => {
    setIsIncomeModalOpen(false);
    setIsExpenseModalOpen(false);
    setIsPatronageModalOpen(false);
    setIsCollectibleModalOpen(false);
    setIsMonthlyDuesModalOpen(false);
    setPayTarget(null);
    setFlash(message);
    void loadAll();
  };

  const submitOpening = (e: FormEvent) => {
    e.preventDefault();
    if (openingBusy) return;
    setOpeningBusy(true);
    setOpeningError(null);
    void (async () => {
      try {
        const data = await api<{ opening: OpeningBalance }>('/api/fund/opening', {
          method: 'POST',
          body: {
            cashPesos: openingCash,
            collectiblesPesos: openingCollectibles,
            occurredOn: openingOn,
            note: openingNote,
            idempotencyKey: openingIdempotencyKey,
          },
        });
        setOpening(data.opening);
        setFlash(
          `Opening balance recorded — ${formatCentavos(data.opening.totalCentavos)} beginning capital.`,
        );
        void loadAll();
      } catch (err) {
        setOpeningError(errorMessage(err, 'Could not record the opening balance.'));
      } finally {
        setOpeningBusy(false);
      }
    })();
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Finances</h1>
          <p className="page-sub">
            Income, expenses, patronage, collectibles and starting capital — all posted to the
            double-entry ledger.
          </p>
        </div>
        <div className="page-head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setHistoryOpen(true)}
          >
            Finance history
          </button>
        </div>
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
            onClick={() => void loadAll()}
          >
            Retry
          </button>
        </div>
      ) : null}

      <div className="chips" role="tablist" aria-label="Finance sections">
        {TABS.map((t) => (
          <button
            key={t.value}
            ref={(element) => {
              tabRefs.current[t.value] = element;
            }}
            id={`finance-tab-${t.value}`}
            type="button"
            role="tab"
            aria-selected={tab === t.value}
            aria-controls={`finance-panel-${t.value}`}
            tabIndex={tab === t.value ? 0 : -1}
            className={tab === t.value ? 'chip chip-on' : 'chip'}
            onClick={() => setTab(t.value)}
            onKeyDown={(event) => onTabKeyDown(event, t.value)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && contributions.length === 0 && expenses.length === 0 && !opening ? (
        <div className="card center">
          <Spinner label="Loading finances" />
        </div>
      ) : (
        <>
          <section
            hidden={tab !== 'income'}
            id="finance-panel-income"
              className="card report-card"
              role="tabpanel"
              aria-labelledby="finance-tab-income"
              tabIndex={0}
            >
              <div className="report-card-head">
                <div>
                  <h2>Income received</h2>
                  <p className="report-note">
                    Donations, monthly dues, fundraising, interest and fees. Cash received is
                    debited to Cash on Hand; collectibles are recorded under Collectibles.
                  </p>
                </div>
                {canWrite ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setIsIncomeModalOpen(true)}
                  >
                    Add income
                  </button>
                ) : null}
              </div>
              {contributions.length === 0 ? (
                <p className="report-empty muted">No income recorded yet.</p>
              ) : (
                <div className="member-list">
                  {contributions.map((c) => (
                    <div key={c.id} className="member-card member-card-static">
                      <div className="member-main">
                        <div className="m-no">
                          {c.contributionNo} · {incomeCategoryLabel(c.category)}
                        </div>
                        <strong>{c.memberName ?? c.payerName ?? 'General fund'}</strong>
                        <div className="m-meta">
                          {formatDate(c.receivedOn)} · {methodLabel(c.method)}
                          {c.reference ? ` · ${c.reference}` : ''}
                        </div>
                        {c.note ? <div className="m-meta">{c.note}</div> : null}
                      </div>
                      <div className="member-side">
                        <strong>{formatCentavos(c.amountCentavos)}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}
</section>

          <section
            hidden={tab !== 'expenses'}
            id="finance-panel-expenses"
              className="card report-card"
              role="tabpanel"
              aria-labelledby="finance-tab-expenses"
              tabIndex={0}
            >
              <div className="report-card-head">
                <div>
                  <h2>Operating expenses</h2>
                  <p className="report-note">
                    Day-to-day costs of running the livelihood fund. Kept separate from patronage
                    distributed to members.
                  </p>
                </div>
                {canWrite ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setIsExpenseModalOpen(true)}
                  >
                    Add expense
                  </button>
                ) : null}
              </div>
              {expenses.length === 0 ? (
                <p className="report-empty muted">No expenses recorded yet.</p>
              ) : (
                <div className="member-list">
                  {expenses.map((x) => (
                    <div key={x.id} className="member-card member-card-static">
                      <div className="member-main">
                        <div className="m-no">
                          {x.expenseNo} · {x.category}
                        </div>
                        <strong>{x.description}</strong>
                        <div className="m-meta">
                          {formatDate(x.paidOn)} · {methodLabel(x.method)}
                          {x.payee ? ` · paid to ${x.payee}` : ''}
                          {x.reference ? ` · ${x.reference}` : ''}
                        </div>
                        {x.note ? <div className="m-meta">{x.note}</div> : null}
                      </div>
                      <div className="member-side">
                        <strong>{formatCentavos(x.amountCentavos)}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}
</section>

          <section
            hidden={tab !== 'patronage'}
            id="finance-panel-patronage"
              className="card report-card"
              role="tabpanel"
              aria-labelledby="finance-tab-patronage"
              tabIndex={0}
            >
              <div className="report-card-head">
                <div>
                  <h2>Patronage to members</h2>
                  <p className="report-note">
                    Cash patronage refunds: automatic 50% of loan interest when fully paid before
                    the due date, 25% when paid on or after the due date. Shown separately from
                    operating expenses.
                  </p>
                </div>
                {canWrite ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setIsPatronageModalOpen(true)}
                  >
                    Distribute patronage
                  </button>
                ) : null}
              </div>
              {distributions.length === 0 ? (
                <p className="report-empty muted">No patronage recorded yet.</p>
              ) : (
                <div className="member-list">
                  {distributions.map((d) => (
                    <div key={d.id} className="member-card member-card-static">
                      <div className="member-main">
                        <div className="m-no">
                          {d.distributionNo}
                          {d.source === 'loan_completion' ? ' · Auto cash refund' : ' · Manual'}
                          {d.loanNo ? ` · Loan ${d.loanNo}` : ''}
                        </div>
                        <strong>
                          {d.memberNo ? `${d.memberNo} · ` : ''}
                          {d.memberName}
                        </strong>
                        <div className="m-meta">
                          {formatDate(d.distributedOn)} · {methodLabel(d.method)}
                          {d.patronageRatePct !== null
                            ? ` · ${d.patronageRatePct}% of ${formatCentavos(d.interestBaseCentavos ?? 0)} interest`
                            : ''}
                          {d.onTime !== null
                            ? d.onTime
                              ? ' · paid before due date'
                              : ' · paid on/after due date'
                            : ''}
                          {d.reference ? ` · ${d.reference}` : ''}
                        </div>
                        {d.note ? <div className="m-meta">{d.note}</div> : null}
                      </div>
                      <div className="member-side">
                        <strong>{formatCentavos(d.amountCentavos)}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}
</section>

          <section
            hidden={tab !== 'collectibles'}
            id="finance-panel-collectibles"
              className="card report-card"
              role="tabpanel"
              aria-labelledby="finance-tab-collectibles"
              tabIndex={0}
            >
              <div className="report-card-head">
                <div>
                  <h2>Collectibles / receivables</h2>
                  <p className="report-note">
                    Amounts still owed to the fund — a receivable, not income.{' '}
                    {collectibleSummary.collectibleCount > 0
                      ? `${formatCentavos(collectibleSummary.outstandingCentavos)} outstanding across ${collectibleSummary.openCount} open of ${collectibleSummary.collectibleCount} record(s).`
                      : ''}
                  </p>
                </div>
                {canWrite ? (
                  <div className="report-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setIsMonthlyDuesModalOpen(true)}
                    >
                      Charge monthly dues
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setIsCollectibleModalOpen(true)}
                    >
                      Add collectible
                    </button>
                  </div>
                ) : null}
              </div>
              {collectibles.length === 0 ? (
                <p className="report-empty muted">No collectibles recorded yet.</p>
              ) : (
                <div className="member-list">
                  {collectibles.map((item) => {
                    const meta = COLLECTIBLE_STATUS_META[item.status];
                    return (
                      <div key={item.id} className="member-card member-card-static">
                        <div className="member-main">
                          <div className="m-no">
                            {item.collectibleNo} · {incomeCategoryLabel(item.category)} ·{' '}
                            {SOURCE_LABELS[item.source ?? 'manual']}{' '}
                            <span className={`pill ${meta.tone}`}>{meta.label}</span>
                          </div>
                          <strong>
                            {item.memberNo ? `${item.memberNo} · ` : ''}
                            {item.memberName}
                          </strong>
                          <div className="m-meta">{item.description}</div>
                          <div className="m-meta">
                            Charged {formatDate(item.chargedOn)} · Paid{' '}
                            {formatCentavos(item.paidCentavos)} of{' '}
                            {formatCentavos(item.amountCentavos)}
                          </div>
                        </div>
                        <div className="member-side">
                          <strong>{formatCentavos(item.balanceCentavos)}</strong>
                          {canWrite && item.status !== 'paid' ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => setPayTarget(item)}
                            >
                              Record payment
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
</section>

          <section
            hidden={tab !== 'opening'}
            id="finance-panel-opening"
              className="card report-card"
              role="tabpanel"
              aria-labelledby="finance-tab-opening"
              tabIndex={0}
            >
              <div className="report-card-head">
                <div>
                  <h2>Opening balance</h2>
                  <p className="report-note">
                    The fund&apos;s starting capital when the books begin. Recorded once — it
                    becomes the Beginning Capital on the financial statements.
                  </p>
                </div>
              </div>
              {opening ? (
                <>
                  <dl className="report-rows">
                    <div className="report-row">
                      <dt>Entry</dt>
                      <dd>{opening.entryNo}</dd>
                    </div>
                    <div className="report-row">
                      <dt>Effective date</dt>
                      <dd>{formatDate(opening.occurredOn)}</dd>
                    </div>
                    <div className="report-row">
                      <dt>Cash on hand</dt>
                      <dd>{formatCentavos(opening.cashCentavos)}</dd>
                    </div>
                    <div className="report-row">
                      <dt>Collectibles / receivables</dt>
                      <dd>{formatCentavos(opening.collectiblesCentavos)}</dd>
                    </div>
                    <div className="report-row report-row-total">
                      <dt>Beginning capital</dt>
                      <dd>{formatCentavos(opening.totalCentavos)}</dd>
                    </div>
                    {opening.note ? (
                      <div className="report-row">
                        <dt>Note</dt>
                        <dd>{opening.note}</dd>
                      </div>
                    ) : null}
                    <div className="report-row">
                      <dt>Recorded by</dt>
                      <dd>{opening.createdByName ?? '—'}</dd>
                    </div>
                  </dl>
                  <p className="report-note">
                    The opening balance cannot be overwritten; later corrections are posted as
                    adjustments and stay in the audit trail.
                  </p>
                </>
              ) : canWrite ? (
                <form onSubmit={submitOpening} className="stack">
                  {openingError ? (
                    <div className="banner banner-error" role="alert">
                      {openingError}
                    </div>
                  ) : null}
                  <div className="field-row">
                    <label className="field">
                      <span>Cash on hand (₱)</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        value={openingCash}
                        onChange={(e) => setOpeningCash(e.target.value)}
                        placeholder="0.00"
                      />
                    </label>
                    <label className="field">
                      <span>Collectibles / receivables (₱)</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        value={openingCollectibles}
                        onChange={(e) => setOpeningCollectibles(e.target.value)}
                        placeholder="0.00"
                      />
                    </label>
                  </div>
                  <div className="field-row">
                    <label className="field">
                      <span>Effective date *</span>
                      <input
                        type="date"
                        value={openingOn}
                        onChange={(e) => setOpeningOn(e.target.value)}
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Note</span>
                      <input
                        value={openingNote}
                        onChange={(e) => setOpeningNote(e.target.value)}
                        placeholder="e.g. Starting capital per financial report"
                        maxLength={300}
                      />
                    </label>
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary btn-block"
                    aria-disabled={openingBusy}
                  >
                    {openingBusy ? 'Recording…' : 'Record opening balance'}
                  </button>
                </form>
              ) : (
                <p className="report-empty muted">
                  No opening balance has been recorded yet.
                </p>
              )}
</section>
        </>
      )}

      {isIncomeModalOpen ? (
        <ContributionModal
          members={members}
          onClose={() => setIsIncomeModalOpen(false)}
          onSaved={afterSaved}
        />
      ) : null}
      {isExpenseModalOpen ? (
        <ExpenseModal onClose={() => setIsExpenseModalOpen(false)} onSaved={afterSaved} />
      ) : null}
      {isPatronageModalOpen ? (
        <PatronageModal
          members={members}
          onClose={() => setIsPatronageModalOpen(false)}
          onSaved={afterSaved}
        />
      ) : null}
      {isCollectibleModalOpen ? (
        <CollectibleModal
          members={members}
          onClose={() => setIsCollectibleModalOpen(false)}
          onSaved={afterSaved}
        />
      ) : null}
      {isMonthlyDuesModalOpen ? (
        <MonthlyDuesModal
          onClose={() => setIsMonthlyDuesModalOpen(false)}
          onSaved={afterSaved}
        />
      ) : null}
      {payTarget ? (
        <CollectiblePayModal
          collectible={payTarget}
          onClose={() => setPayTarget(null)}
          onSaved={afterSaved}
        />
      ) : null}
      {historyOpen ? (
        <FinanceHistoryDrawer onClose={() => setHistoryOpen(false)} />
      ) : null}
    </div>
  );
}
