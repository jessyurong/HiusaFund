import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { canManageFinances } from '../../api/_shared/domain';
import { formatCentavos } from '../../api/_shared/money';
import { manilaToday } from '../../api/_shared/dates';
import { formatDate } from '../lib/format';
import type { ReportsResponse } from '../../api/_shared/reports';
import Spinner from '../components/Spinner';

type Tone = 'green' | 'red' | 'blue' | 'amber' | 'teal';

function StatCard({
  label,
  value,
  hint,
  tone = 'teal',
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
}) {
  return (
    <div className={`stat-card stat-card-${tone}`}>
      <span className="stat-label">{label}</span>
      <strong>{value}</strong>
      {hint ? <small className="stat-hint">{hint}</small> : null}
    </div>
  );
}

export default function DashboardPage() {
  const { user } = useAuth();
  const canWrite = canManageFinances(user?.role);
  const [report, setReport] = useState<ReportsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const today = manilaToday();
  const monthStart = `${today.slice(0, 7)}-01`;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const data = await api<ReportsResponse>(
          `/api/reports?from=${monthStart}&to=${today}`,
        );
        if (!cancelled) {
          setReport(data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof ApiError
              ? err.message
              : 'Unable to load the dashboard. Check your connection and try again.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [monthStart, today]);

  if (loading) {
    return (
      <div className="page">
        <div className="page-head">
          <h1>Dashboard</h1>
          <p className="page-sub">Loading fund figures…</p>
        </div>
        <div className="card center dashboard-loading" aria-busy="true">
          <Spinner label="Loading dashboard" />
        </div>
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="page">
        <div className="page-head">
          <h1>Dashboard</h1>
        </div>
        <div className="banner banner-error" role="alert">
          {error ?? 'Unable to load the dashboard. Try again.'}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => window.location.reload()}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const st = report.statements;
  const pos = st.position;
  const isDeficit = st.netResultAfterDistributionCentavos < 0;
  const deficitText = isDeficit ? 'Net deficit' : 'Net surplus';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="page-sub">
            Fund position and this period’s results · {formatDate(monthStart)} – {formatDate(today)}
          </p>
        </div>
      </div>

      {/* Key figures */}
      <section className="hero-sheet" aria-label="Ending fund balance">
        <div>
          <p className="hero-sheet-label">Ending fund balance</p>
          <p className="hero-sheet-value">{formatCentavos(pos.endingFundBalanceCentavos)}</p>
          <p className="hero-sheet-meta">
            Cash {formatCentavos(pos.cashOnHandCentavos)} + receivables{' '}
            {formatCentavos(pos.collectiblesAndReceivablesCentavos)}
          </p>
        </div>
        <span className={`stamp ${pos.balanced ? '' : 'stamp-bad'}`}>
          {pos.balanced ? 'Books balanced' : 'Books off balance'}
        </span>
      </section>

      <div className="stat-grid" aria-label="Key figures">
        <StatCard
          label="Cash on hand"
          value={formatCentavos(pos.cashOnHandCentavos)}
          hint="Available to lend"
          tone="teal"
        />
        <StatCard
          label="Collectibles / receivables"
          value={formatCentavos(pos.collectiblesAndReceivablesCentavos)}
          hint="Dues, fees & penalties"
          tone="blue"
        />
        <StatCard
          label="Total assets"
          value={formatCentavos(pos.totalAssetsCentavos)}
          hint="Cash + receivables"
          tone="green"
        />
      </div>

      <div className="dashboard-grid">
        {/* Period results */}
        <section className="card dashboard-card" aria-labelledby="period-results-heading">
          <div className="card-head">
            <h2 id="period-results-heading">This period</h2>
            <span className="card-meta">{formatDate(monthStart)} – {formatDate(today)}</span>
          </div>
          <dl className="kv dashboard-kv">
            <div className="kv-row">
              <dt>Total income</dt>
              <dd>{formatCentavos(st.income.totalIncomeCentavos)}</dd>
            </div>
            <div className="kv-row">
              <dt>Total expenses</dt>
              <dd>{formatCentavos(st.expenses.totalCentavos)}</dd>
            </div>
            <div className="kv-row">
              <dt>Surplus before patronage</dt>
              <dd>{formatCentavos(st.surplusBeforePatronageCentavos)}</dd>
            </div>
            <div className="kv-row">
              <dt>Patronage distributed</dt>
              <dd>{formatCentavos(st.patronageDistributedCentavos)}</dd>
            </div>
            <div className="kv-row kv-row-total">
              <dt>{deficitText} after distribution</dt>
              <dd className={isDeficit ? 'pill pill-red' : 'pill pill-green'}>
                {formatCentavos(st.netResultAfterDistributionCentavos)}
              </dd>
            </div>
          </dl>
        </section>

        {/* Capital & position */}
        <section className="card dashboard-card" aria-labelledby="capital-heading">
          <div className="card-head">
            <h2 id="capital-heading">Capital &amp; position</h2>
            <span className="card-meta">as of {formatDate(today)}</span>
          </div>
          <dl className="kv dashboard-kv">
            <div className="kv-row">
              <dt>Beginning capital</dt>
              <dd>{formatCentavos(pos.beginningCapitalCentavos)}</dd>
            </div>
            {pos.capitalAdditionsCentavos !== 0 ? (
              <div className="kv-row">
                <dt>Capital additions</dt>
                <dd>{formatCentavos(pos.capitalAdditionsCentavos)}</dd>
              </div>
            ) : null}
            <div className="kv-row">
              <dt>{isDeficit ? 'Less: Net deficit' : 'Add: Net surplus'}</dt>
              <dd>{formatCentavos(pos.netResultCentavos)}</dd>
            </div>
            <div className="kv-row kv-row-total">
              <dt>Ending fund balance</dt>
              <dd><strong>{formatCentavos(pos.endingFundBalanceCentavos)}</strong></dd>
            </div>
            <div className="kv-row">
              <dt>Books balanced</dt>
              <dd>
                <span className={`pill ${pos.balanced ? 'pill-green' : 'pill-red'}`}>
                  {pos.balanced ? 'Yes' : 'No'}
                </span>
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Quick actions */}
      <section className="card dashboard-card" aria-labelledby="quick-actions-heading">
        <div className="card-head">
          <h2 id="quick-actions-heading">Quick actions</h2>
        </div>
        <div className="quick-actions">
          {canWrite ? (
            <>
              <Link to="/finances" className="btn btn-primary">Record income</Link>
              <Link to="/finances?tab=expenses" className="btn">Add expense</Link>
              <Link to="/finances?tab=patronage" className="btn">Distribute patronage</Link>
              <Link to="/finances?tab=collectibles" className="btn">Charge collectible</Link>
            </>
          ) : null}
          <Link to="/reports" className="btn btn-ghost">Full financial statements</Link>
          <Link to="/members" className="btn btn-ghost">{canWrite ? 'Manage members' : 'Members'}</Link>
          <Link to="/loans" className="btn btn-ghost">Loans &amp; payments</Link>
          <Link to="/attendance" className="btn btn-ghost">Attendance</Link>
        </div>
      </section>

      <div className="dashboard-grid">
        {/* Top income sources (from period) */}
        {st.income.lines.some(l => l.amountCentavos > 0) && (
          <section className="card dashboard-card" aria-labelledby="income-breakdown-heading">
            <div className="card-head">
              <h2 id="income-breakdown-heading">Income breakdown</h2>
              <span className="card-meta">this period</span>
            </div>
            <dl className="kv dashboard-kv">
              {st.income.lines
                .filter(l => l.amountCentavos > 0)
                .map(line => (
                  <div key={line.account} className="kv-row">
                    <dt>{line.label}</dt>
                    <dd>{formatCentavos(line.amountCentavos)}</dd>
                  </div>
                ))}
            </dl>
          </section>
        )}

        {/* Top expense categories (from period) */}
        {st.expenses.byCategory.length > 0 && (
          <section className="card dashboard-card" aria-labelledby="expense-breakdown-heading">
            <div className="card-head">
              <h2 id="expense-breakdown-heading">Expense categories</h2>
              <span className="card-meta">this period</span>
            </div>
            <dl className="kv dashboard-kv">
              {st.expenses.byCategory.map(cat => (
                <div key={cat.category} className="kv-row">
                  <dt>{cat.category}</dt>
                  <dd>{formatCentavos(cat.amountCentavos)}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </div>
    </div>
  );
}