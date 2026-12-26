import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import Spinner from '../components/Spinner';
import { actionLabel, actionTone, formatDateTime } from '../lib/format';
import type { AuditEntry } from '../../api/_shared/domain';

type EntityFilter =
  | ''
  | 'member'
  | 'loan'
  | 'payment'
  | 'contribution'
  | 'expense'
  | 'patronage'
  | 'collectible'
  | 'fund'
  | 'user'
  | 'meeting'
  | 'settings'
  | 'loan_request';

export default function AuditPage() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [entityType, setEntityType] = useState<EntityFilter>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (entityType) qs.set('entityType', entityType);
      const data = await api<{ entries: AuditEntry[]; total: number }>(`/api/audit?${qs}`);
      if (seq !== requestSeq.current) return;
      setEntries(data.entries);
      setTotal(data.total);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(
        err instanceof ApiError ? err.message : 'Unable to load the audit trail. Try again.',
      );
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [entityType]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Audit trail</h1>
          <p className="page-sub">
            {loading
              ? entries.length > 0
                ? 'Refreshing…'
                : 'Loading…'
              : error && entries.length === 0
                ? 'Unable to load the audit trail'
                : `${total} record${total === 1 ? '' : 's'} — who did what, and when`}
          </p>
        </div>
        <div className="chips" role="group" aria-label="Filter by record type">
          {(
            [
              { value: '', label: 'All' },
              { value: 'member', label: 'Members' },
              { value: 'loan', label: 'Loans' },
              { value: 'payment', label: 'Payments' },
              { value: 'contribution', label: 'Income' },
              { value: 'expense', label: 'Expenses' },
              { value: 'patronage', label: 'Patronage' },
              { value: 'collectible', label: 'Collectibles' },
              { value: 'fund', label: 'Opening' },
              { value: 'meeting', label: 'Attendance' },
              { value: 'settings', label: 'Settings' },
              { value: 'loan_request', label: 'Loan requests' },
              { value: 'user', label: 'Accounts / sign-ins' },
            ] as const
          ).map((f) => (
            <button
              key={f.value || 'all'}
              type="button"
              className={`chip ${entityType === f.value ? 'chip-on' : ''}`}
              onClick={() => setEntityType(f.value)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-disabled={loading}
            onClick={() => {
              if (!loading) void load();
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

      {loading && entries.length === 0 ? (
        <div className="card center" aria-busy="true">
          <Spinner label="Loading audit trail…" />
        </div>
      ) : error && entries.length === 0 ? null : entries.length === 0 ? (
        <div className="card empty">
          <p>{entityType ? 'No audit entries match this filter.' : 'Nothing recorded yet.'}</p>
          {entityType ? (
            <button type="button" className="btn btn-primary" onClick={() => setEntityType('')}>
              Show all records
            </button>
          ) : null}
        </div>
      ) : (
        <>
          {loading ? (
            <p className="loading-note" role="status">
              Refreshing audit trail…
            </p>
          ) : null}
          <ul className="audit-list" aria-busy={loading}>
          {entries.map((entry) => (
            <li key={entry.id} className="audit-item">
              <div className="audit-top">
                <span className={`badge ${actionTone(entry.action)}`}>
                  {actionLabel(entry.action)}
                </span>
                <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt)}</time>
              </div>
              <div className="audit-who">
                {entry.actorLabel ? (
                  <span>{entry.actorLabel}</span>
                ) : (
                  <span className="muted">System</span>
                )}
                <span className="muted mono">{entry.entityType}</span>
              </div>
              {entry.before || entry.after ? (
                <details>
                  <summary>Details</summary>
                  <div className="audit-detail">
                    {entry.before ? (
                      <div>
                        <h4>Before</h4>
                        <pre>{JSON.stringify(entry.before, null, 2)}</pre>
                      </div>
                    ) : null}
                    {entry.after ? (
                      <div>
                        <h4>After</h4>
                        <pre>{JSON.stringify(entry.after, null, 2)}</pre>
                      </div>
                    ) : null}
                    {entry.ip ? (
                      <p className="muted">
                        IP <span className="mono">{entry.ip}</span>
                      </p>
                    ) : null}
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
        </>
      )}
    </div>
  );
}
