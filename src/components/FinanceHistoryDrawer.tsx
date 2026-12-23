import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { formatDate } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import type { FinanceHistoryEntry, PaymentMethod } from '../../api/_shared/domain';
import Spinner from './Spinner';

type Filter = 'all' | 'addition' | 'deduction';

const PAGE_SIZE = 100;

const FILTERS: ReadonlyArray<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'addition', label: 'Additions' },
  { value: 'deduction', label: 'Deductions' },
];

const timeFmt = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  hour: 'numeric',
  minute: '2-digit',
});

function methodLabel(method: PaymentMethod | null): string {
  if (!method) return '';
  if (method === 'gcash') return 'GCash';
  if (method === 'bank') return 'Bank transfer';
  return 'Cash';
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export default function FinanceHistoryDrawer({ onClose }: { onClose: () => void }) {
  const [entries, setEntries] = useState<FinanceHistoryEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const offsetRef = useRef(0);
  const requestSeq = useRef(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async (reset: boolean) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const offset = reset ? 0 : offsetRef.current;
      const page = await api<{
        entries: FinanceHistoryEntry[];
        hasMore: boolean;
        limit: number;
      }>(`/api/finance/history?limit=${PAGE_SIZE}&offset=${offset}`);
      if (seq !== requestSeq.current) return;
      setEntries((prev) => (reset ? page.entries : [...prev, ...page.entries]));
      offsetRef.current = offset + page.entries.length;
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(err, 'Could not load finance history.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => closeRef.current?.focus(), 30);
    void load(true);
    return () => {
      window.clearTimeout(timer);
      returnFocusRef.current?.focus?.();
    };
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const visible = useMemo(
    () => (filter === 'all' ? entries : entries.filter((e) => e.direction === filter)),
    [entries, filter],
  );

  const groups = useMemo(() => {
    const byDate = new Map<string, FinanceHistoryEntry[]>();
    for (const entry of visible) {
      const list = byDate.get(entry.occurredOn) ?? [];
      list.push(entry);
      byDate.set(entry.occurredOn, list);
    }
    return Array.from(byDate, ([date, items]) => ({ date, items }));
  }, [visible]);

  const added = visible
    .filter((e) => e.direction === 'addition')
    .reduce((sum, e) => sum + e.amountCentavos, 0);
  const deducted = visible
    .filter((e) => e.direction === 'deduction')
    .reduce((sum, e) => sum + e.amountCentavos, 0);

  const emptyMessage =
    filter === 'all'
      ? 'No cash movements recorded yet.'
      : `No ${filter === 'addition' ? 'additions' : 'deductions'} yet.`;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="finance-history-title"
      >
        <header className="drawer-head">
          <div>
            <p className="drawer-kicker">Fund ledger</p>
            <h2 id="finance-history-title">Finance history</h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close finance history"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <div className="drawer-filters" role="group" aria-label="Filter finance history">
          {FILTERS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={filter === option.value}
              className={filter === option.value ? 'chip chip-on' : 'chip'}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="drawer-summary">
          <div>
            <span>Added</span>
            <strong>{formatCentavos(added)}</strong>
          </div>
          <div>
            <span>Deducted</span>
            <strong>{formatCentavos(deducted)}</strong>
          </div>
          <div>
            <span>Entries</span>
            <strong>{visible.length}</strong>
          </div>
        </div>

        <div className="drawer-body">
          {loading && entries.length === 0 ? (
            <div className="drawer-center">
              <Spinner label="Loading finance history" />
            </div>
          ) : error ? (
            <div className="drawer-error" role="alert">
              <p>{error}</p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load(true)}>
                Retry
              </button>
            </div>
          ) : groups.length === 0 ? (
            <div className="drawer-empty">
              <p>{emptyMessage}</p>
              <p className="muted">
                Additions are money received into the fund; deductions are expenses, loan
                disbursements and patronage distributions paid out.
              </p>
            </div>
          ) : (
            groups.map((group) => (
              <section key={group.date} className="drawer-group">
                <h3>{formatDate(group.date)}</h3>
                <ul>
                  {group.items.map((entry) => {
                    const meta = [
                      methodLabel(entry.method),
                      entry.reference,
                      entry.note,
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <li key={entry.id} className="fh-item">
                        <span
                          className={`fh-sign ${entry.direction}`}
                          aria-hidden="true"
                        >
                          {entry.direction === 'addition' ? '+' : '−'}
                        </span>
                        <div className="fh-main">
                          <div className="fh-label">{entry.label}</div>
                          <div className="fh-source">
                            {entry.source}
                            {entry.detail ? ` · ${entry.detail}` : ''}
                          </div>
                          <div className="fh-meta">
                            {meta ? `${meta} · ` : ''}
                            Recorded {timeFmt.format(new Date(entry.recordedAt))} by{' '}
                            {entry.recordedBy}
                          </div>
                        </div>
                        <div className="fh-side">
                          <strong className={`fh-amount ${entry.direction}`}>
                            {entry.direction === 'addition' ? '+' : '−'}
                            {formatCentavos(entry.amountCentavos)}
                          </strong>
                          <span className="fh-entry-no">{entry.entryNo}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>

        <footer className="drawer-foot">
          {hasMore ? (
            <button
              type="button"
              className="btn btn-ghost btn-block"
              disabled={loading}
              onClick={() => void load(false)}
            >
              {loading ? 'Loading…' : 'Load more'}
            </button>
          ) : (
            <p>
              {visible.length} {visible.length === 1 ? 'entry' : 'entries'}
              {filter !== 'all' ? ` · ${filter === 'addition' ? 'additions' : 'deductions'}` : ''}
            </p>
          )}
        </footer>
      </aside>
    </>
  );
}