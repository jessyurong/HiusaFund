import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, downloadFile } from '../lib/api';
import { formatDate } from '../lib/format';
import { formatCentavos } from '../../api/_shared/money';
import { manilaToday } from '../../api/_shared/dates';
import type { LoanStatus, Member } from '../../api/_shared/domain';
import type {
  AgingBuckets,
  MemberStatement,
  ReportsResponse,
} from '../../api/_shared/reports';
import Spinner from '../components/Spinner';

const ALL_TIME_FROM = '2000-01-01';
const MAX_STATEMENT_ROWS = 8;

const AGING_COLUMNS: ReadonlyArray<{ field: keyof AgingBuckets; label: string }> = [
  { field: 'currentCentavos', label: 'Current' },
  { field: 'days1to30Centavos', label: '1–30' },
  { field: 'days31to60Centavos', label: '31–60' },
  { field: 'days61to90Centavos', label: '61–90' },
  { field: 'days90plusCentavos', label: '90+' },
  { field: 'totalCentavos', label: 'Total' },
];

const LOAN_STATUS_META: Record<LoanStatus, { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'pill-teal' },
  fully_paid: { label: 'Fully paid', tone: 'pill-green' },
  pending: { label: 'Pending', tone: 'pill-amber' },
  approved: { label: 'Approved', tone: 'pill-blue' },
  rejected: { label: 'Rejected', tone: 'pill-gray' },
  voided: { label: 'Voided', tone: 'pill-gray' },
};

type Preset = 'month' | 'year' | 'all';

type ExportKey = 'fund' | 'aging' | 'overdue' | 'member';

function ReportRow({
  label,
  value,
  total,
}: {
  label: string;
  value: string;
  total?: boolean;
}) {
  return (
    <div className={total ? 'report-row report-row-total' : 'report-row'}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function deductionText(centavos: number): string {
  return centsInParens(Math.abs(centavos));
}

function centsInParens(centavos: number): string {
  return `(${formatCentavos(centavos)})`;
}

function resultText(centavos: number): string {
  return centavos < 0 ? centsInParens(Math.abs(centavos)) : formatCentavos(centavos);
}

function allocationText(a: { principal: number; interest: number; penalty: number }): string {
  return `P ${formatCentavos(a.principal)} · I ${formatCentavos(a.interest)} · Pen ${formatCentavos(a.penalty)}`;
}

export default function ReportsPage() {
  const today = manilaToday();
  const monthStart = `${today.slice(0, 7)}-01`;
  const yearStart = `${today.slice(0, 4)}-01-01`;

  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const rangeErrorId = useId();

  const [report, setReport] = useState<ReportsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reportSeq = useRef(0);

  const [exporting, setExporting] = useState<ExportKey | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const [members, setMembers] = useState<Member[]>([]);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [statement, setStatement] = useState<MemberStatement | null>(null);
  const [statementLoading, setStatementLoading] = useState(false);
  const [statementError, setStatementError] = useState<string | null>(null);
  const statementSeq = useRef(0);

  const rangeError =
    !from || !to
      ? 'Choose both a from and to date.'
      : from > to
        ? 'The from date cannot be after the to date.'
        : null;

  const preset: Preset | null =
    to === today && from === monthStart
      ? 'month'
      : to === today && from === yearStart
        ? 'year'
        : to === today && from === ALL_TIME_FROM
          ? 'all'
          : null;

  const loadReport = useCallback(async () => {
    if (rangeError) return;
    const seq = ++reportSeq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ from, to });
      const data = await api<ReportsResponse>(`/api/reports?${qs}`);
      if (seq !== reportSeq.current) return;
      setReport(data);
      setError(null);
    } catch (err) {
      if (seq !== reportSeq.current) return;
      setError(
        err instanceof ApiError ? err.message : 'Unable to load the report. Check your connection and try again.',
      );
    } finally {
      if (seq === reportSeq.current) setLoading(false);
    }
  }, [from, to, rangeError]);

  useEffect(() => {
    if (rangeError) {
      // Cancel any in-flight refresh and stop showing the loading state; the
      // reason is shown next to the date fields.
      reportSeq.current += 1;
      setLoading(false);
      return;
    }
    void loadReport();
  }, [loadReport, rangeError]);

  const loadMembers = useCallback(async () => {
    setMembersError(null);
    try {
      const data = await api<{ members: Member[] }>('/api/members?limit=200');
      setMembers(data.members);
    } catch (err) {
      setMembersError(err instanceof ApiError ? err.message : 'Unable to load members. Check your connection and try again.');
    }
  }, []);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const loadStatement = useCallback(async (memberId: string) => {
    const seq = ++statementSeq.current;
    if (!memberId) {
      setStatement(null);
      setStatementError(null);
      setStatementLoading(false);
      return;
    }
    setStatementLoading(true);
    setStatementError(null);
    try {
      const data = await api<{ statement: MemberStatement }>(
        `/api/reports/member?memberId=${encodeURIComponent(memberId)}`,
      );
      if (seq !== statementSeq.current) return;
      setStatement(data.statement);
    } catch (err) {
      if (seq !== statementSeq.current) return;
      setStatement(null);
      setStatementError(
        err instanceof ApiError ? err.message : 'Unable to load the member statement. Check your connection and try again.',
      );
    } finally {
      if (seq === statementSeq.current) setStatementLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatement(selectedMemberId);
  }, [selectedMemberId, loadStatement]);

  const applyPreset = (nextFrom: string, nextTo: string) => {
    setFrom(nextFrom);
    setTo(nextTo);
  };

  const handleExport = async (key: ExportKey, path: string) => {
    if (exporting) return;
    setExporting(key);
    setExportError(null);
    try {
      await downloadFile(path);
    } catch (err) {
      setExportError(
        err instanceof ApiError
          ? err.message
          : 'Unable to generate the export. Try again.',
      );
    } finally {
      setExporting(null);
    }
  };

  const periodExportPath = (type: 'fund' | 'aging' | 'overdue'): string => {
    if (!report) return '';
    const qs = new URLSearchParams({ type, from: report.period.from, to: report.period.to });
    return `/api/reports/export?${qs}`;
  };

  const exportLabel = (key: ExportKey, idle: string) => (exporting === key ? 'Preparing…' : idle);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="page-sub">
            {report
              ? `As of ${formatDate(report.asOfDate)} · ${formatDate(report.period.from)} – ${formatDate(report.period.to)}`
              : 'Fund summary, loan aging and member statements from the double-entry journal.'}
          </p>
        </div>
      </div>

      <section className="card report-period" aria-label="Report period">
        <div className="report-period-fields">
          <label className="field">
            <span>From</span>
            <input
              type="date"
              value={from}
              max={today}
              onChange={(e) => setFrom(e.target.value)}
              aria-invalid={rangeError && (!from || from > to) ? true : undefined}
              aria-describedby={rangeError ? rangeErrorId : undefined}
            />
          </label>
          <label className="field">
            <span>To</span>
            <input
              type="date"
              value={to}
              max={today}
              onChange={(e) => setTo(e.target.value)}
              aria-invalid={rangeError && (!to || from > to) ? true : undefined}
              aria-describedby={rangeError ? rangeErrorId : undefined}
            />
          </label>
        </div>
        <div className="chips" role="group" aria-label="Quick periods">
          <button
            type="button"
            className={preset === 'month' ? 'chip chip-on' : 'chip'}
            aria-pressed={preset === 'month'}
            onClick={() => applyPreset(monthStart, today)}
          >
            This month
          </button>
          <button
            type="button"
            className={preset === 'year' ? 'chip chip-on' : 'chip'}
            aria-pressed={preset === 'year'}
            onClick={() => applyPreset(yearStart, today)}
          >
            This year
          </button>
          <button
            type="button"
            className={preset === 'all' ? 'chip chip-on' : 'chip'}
            aria-pressed={preset === 'all'}
            onClick={() => applyPreset(ALL_TIME_FROM, today)}
          >
            All time
          </button>
        </div>
        {rangeError ? (
          <p id={rangeErrorId} className="report-range-error" role="alert">
            {rangeError}
          </p>
        ) : null}
      </section>

      {exportError ? (
        <div className="banner banner-error" role="alert">
          <span>{exportError}</span>
        </div>
      ) : null}

      {!report && loading ? (
        <div className="card center">
          <Spinner label="Building report…" />
        </div>
      ) : !report && error ? (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadReport()}>
            Retry
          </button>
        </div>
      ) : !report ? (
        <p className="report-hint">Choose a valid period to see the reports.</p>
      ) : (
        <>
          {loading ? (
            <p className="loading-note" role="status">
              Refreshing report…
            </p>
          ) : null}
          {error ? (
            <div className="banner banner-error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void loadReport()}
              >
                Retry
              </button>
            </div>
          ) : null}

          {/* ---------- Statement of Income ---------- */}
          <section className="card report-card" aria-labelledby="report-income-heading">
            <div className="report-card-head">
              <div>
                <h2 id="report-income-heading">Statement of Income</h2>
                <p className="report-note">
                  {formatDate(report.period.from)} – {formatDate(report.period.to)}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-disabled={exporting !== null}
                onClick={() => void handleExport('fund', periodExportPath('fund'))}
              >
                {exportLabel('fund', 'Download financial statements CSV')}
              </button>
            </div>
            <dl className="report-rows">
              {report.statements.income.lines.map((line) => (
                <ReportRow
                  key={line.account}
                  label={line.label}
                  value={formatCentavos(line.amountCentavos)}
                />
              ))}
              <ReportRow
                label="TOTAL INCOME"
                value={formatCentavos(report.statements.income.totalIncomeCentavos)}
                total
              />
            </dl>
          </section>

          {/* ---------- Expenses & Patronage ---------- */}
          <section className="card report-card" aria-labelledby="report-expenses-heading">
            <div className="report-card-head">
              <div>
                <h2 id="report-expenses-heading">Expenses &amp; Patronage</h2>
                <p className="report-note">
                  Operating expenses are presented separately from patronage distributed to members.
                </p>
              </div>
            </div>
            <dl className="report-rows">
              <ReportRow
                label="Total expenses"
                value={formatCentavos(report.statements.expenses.totalCentavos)}
              />
              {report.statements.expenses.byCategory.map((line) => (
                <div key={line.category} className="report-row report-row-sub">
                  <dt>{line.category}</dt>
                  <dd>{formatCentavos(line.amountCentavos)}</dd>
                </div>
              ))}
              <ReportRow
                label="Patronage distributed to members"
                value={formatCentavos(report.statements.patronageDistributedCentavos)}
              />
              <ReportRow
                label="TOTAL EXPENSES AND DISTRIBUTION"
                value={formatCentavos(report.statements.totalExpensesAndDistributionCentavos)}
                total
              />
            </dl>
          </section>

          {/* ---------- Computation of Financial Result ---------- */}
          <section className="card report-card" aria-labelledby="report-result-heading">
            <div className="report-card-head">
              <div>
                <h2 id="report-result-heading">Computation of Financial Result</h2>
                <p className="report-note">
                  For the period {formatDate(report.period.from)} – {formatDate(report.period.to)}.
                </p>
              </div>
            </div>
            <dl className="report-rows">
              <ReportRow
                label="Total income"
                value={formatCentavos(report.statements.income.totalIncomeCentavos)}
              />
              <ReportRow
                label="Less: Total expenses"
                value={deductionText(report.statements.expenses.totalCentavos)}
              />
              <ReportRow
                label="Surplus before patronage"
                value={resultText(report.statements.surplusBeforePatronageCentavos)}
                total
              />
              <ReportRow
                label="Less: Patronage distributed"
                value={deductionText(report.statements.patronageDistributedCentavos)}
              />
              <ReportRow
                label={
                  report.statements.netResultAfterDistributionCentavos < 0
                    ? 'Net deficit after distribution'
                    : 'Net surplus after distribution'
                }
                value={resultText(report.statements.netResultAfterDistributionCentavos)}
                total
              />
            </dl>
            {report.statements.netResultAfterDistributionCentavos < 0 ? (
              <p className="report-note">
                The net deficit is covered by accumulated funds (beginning capital).
              </p>
            ) : null}
          </section>

          {/* ---------- Statement of Financial Position ---------- */}
          <section className="card report-card" aria-labelledby="report-position-heading">
            <div className="report-card-head">
              <div>
                <h2 id="report-position-heading">Statement of Financial Position</h2>
                <p className="report-note">
                  As of {formatDate(report.statements.asOfDate)}. Collectibles are amounts still owed
                  to the fund — a receivable, not income.
                </p>
              </div>
              <span
                className={`stamp ${report.statements.position.balanced ? '' : 'stamp-bad'}`}
              >
                {report.statements.position.balanced ? 'Books balanced' : 'Out of balance'}
              </span>
            </div>
            <h3 className="report-subhead">Assets</h3>
            <dl className="report-rows">
              <ReportRow
                label="Cash on hand"
                value={formatCentavos(report.statements.position.cashOnHandCentavos)}
              />
              <ReportRow
                label="Collectibles / receivables"
                value={formatCentavos(report.statements.position.collectiblesAndReceivablesCentavos)}
              />
              <ReportRow
                label="Loans receivable (principal)"
                value={formatCentavos(report.statements.position.loansReceivableCentavos)}
              />
              <div className="report-row report-row-sub">
                <dt>Other collectibles</dt>
                <dd>{formatCentavos(report.statements.position.otherCollectiblesCentavos)}</dd>
              </div>
              <ReportRow
                label="TOTAL ASSETS"
                value={formatCentavos(report.statements.position.totalAssetsCentavos)}
                total
              />
            </dl>
            <h3 className="report-subhead">Capital</h3>
            <dl className="report-rows">
              <ReportRow
                label="Beginning capital"
                value={formatCentavos(report.statements.position.beginningCapitalCentavos)}
              />
              {report.statements.position.capitalAdditionsCentavos !== 0 ? (
                <ReportRow
                  label="Add: Capital additions"
                  value={formatCentavos(report.statements.position.capitalAdditionsCentavos)}
                />
              ) : null}
              <ReportRow
                label={
                  report.statements.position.netResultCentavos < 0
                    ? 'Less: Net deficit after distribution'
                    : 'Add: Net surplus after distribution'
                }
                value={
                  report.statements.position.netResultCentavos < 0
                    ? deductionText(report.statements.position.netResultCentavos)
                    : formatCentavos(report.statements.position.netResultCentavos)
                }
              />
              <ReportRow
                label="ENDING FUND BALANCE"
                value={formatCentavos(report.statements.position.endingFundBalanceCentavos)}
                total
              />
            </dl>
          </section>

          {/* ---------- Trial Balance ---------- */}
          <section className="card report-card" aria-labelledby="report-trial-heading">
            <div className="report-card-head">
              <div>
                <h2 id="report-trial-heading">Trial Balance</h2>
                <p className="report-note">
                  All account balances as of {formatDate(report.statements.asOfDate)}.
                </p>
              </div>
              <span
                className={`stamp ${report.statements.trialBalance.balanced ? '' : 'stamp-bad'}`}
              >
                {report.statements.trialBalance.balanced ? 'Debit = Credit' : 'Out of balance'}
              </span>
            </div>
            <div className="table-wrap">
              <table className="schedule-table report-table" aria-label="Trial balance">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="report-num">Debit (₱)</th>
                    <th className="report-num">Credit (₱)</th>
                  </tr>
                </thead>
                <tbody>
                  {report.statements.trialBalance.rows.map((row) => (
                    <tr key={row.account}>
                      <td>{row.label}</td>
                      <td className="report-num">
                        {row.debitCentavos > 0 ? formatCentavos(row.debitCentavos) : '—'}
                      </td>
                      <td className="report-num">
                        {row.creditCentavos > 0 ? formatCentavos(row.creditCentavos) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>TOTAL</td>
                    <td className="report-num">
                      {formatCentavos(report.statements.trialBalance.totalDebitCentavos)}
                    </td>
                    <td className="report-num">
                      {formatCentavos(report.statements.trialBalance.totalCreditCentavos)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          {/* ---------- Loan aging ---------- */}
          <section className="card report-card" aria-labelledby="report-aging-heading">
            <div className="report-card-head">
              <div>
                <h2 id="report-aging-heading">Loan aging by member</h2>
                <p className="report-note">
                  {report.portfolio.overdueLoanCount > 0
                    ? `${report.portfolio.overdueLoanCount} overdue loan${report.portfolio.overdueLoanCount === 1 ? '' : 's'} across ${report.portfolio.overdueMemberCount} member${report.portfolio.overdueMemberCount === 1 ? '' : 's'}.`
                    : 'No overdue loans.'}
                </p>
              </div>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-disabled={exporting !== null}
                  onClick={() => void handleExport('aging', periodExportPath('aging'))}
                >
                  {exportLabel('aging', 'Export aging CSV')}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={report.overdueLoans.length === 0}
                  aria-disabled={exporting !== null}
                  onClick={() => void handleExport('overdue', periodExportPath('overdue'))}
                >
                  {exportLabel('overdue', 'Export overdue list CSV')}
                </button>
              </div>
            </div>

            <div className="stat-grid">
              <div className="stat-card">
                <span>Active loans</span>
                <strong>{report.portfolio.activeLoanCount}</strong>
              </div>
              <div className="stat-card">
                <span>Outstanding total</span>
                <strong>{formatCentavos(report.portfolio.totalOutstandingCentavos)}</strong>
              </div>
              <div className="stat-card">
                <span>Overdue loans</span>
                <strong
                  className={report.portfolio.overdueLoanCount > 0 ? 'text-red' : undefined}
                >
                  {report.portfolio.overdueLoanCount}
                </strong>
              </div>
              <div className="stat-card">
                <span>Members overdue</span>
                <strong>{report.portfolio.overdueMemberCount}</strong>
              </div>
            </div>

            {report.agingByMember.length === 0 ? (
              <p className="report-empty muted">No active loans yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="schedule-table report-table" aria-label="Loan aging by member">
                  <thead>
                    <tr>
                      <th>Member</th>
                      {AGING_COLUMNS.map((col) => (
                        <th key={col.field} className="report-num">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.agingByMember.map((row) => (
                      <tr key={row.memberId}>
                        <td>
                          <span className="m-no">{row.memberNo}</span> {row.memberName}
                          {row.overdueLoanCount > 0 ? (
                            <span className="report-flag">
                              {' '}
                              · {row.overdueLoanCount} overdue
                            </span>
                          ) : null}
                        </td>
                        {AGING_COLUMNS.map((col) => (
                          <td key={col.field} className="report-num">
                            {formatCentavos(row[col.field])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>Total</td>
                      {AGING_COLUMNS.map((col) => (
                        <td key={col.field} className="report-num">
                          {formatCentavos(report.agingTotals[col.field])}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}

            {report.overdueLoans.length > 0 ? (
              <>
                <h3 className="report-subhead">Overdue loans</h3>
                <div className="table-wrap">
                  <table className="schedule-table report-table" aria-label="Overdue loans">
                    <thead>
                      <tr>
                        <th>Loan</th>
                        <th>Member</th>
                        <th className="report-num">Days overdue</th>
                        <th className="report-num">Installments</th>
                        <th className="report-num">Outstanding</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.overdueLoans.map((loan) => (
                        <tr key={loan.loanId}>
                          <td className="mono">{loan.loanNo}</td>
                          <td>{loan.memberName}</td>
                          <td className="report-num">{loan.oldestOverdueDays}</td>
                          <td className="report-num">{loan.overdueInstallments}</td>
                          <td className="report-num">
                            {formatCentavos(loan.outstandingTotalCentavos)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
          </section>

          {/* ---------- Member statement ---------- */}
          <section className="card report-card" aria-labelledby="report-statement-heading">
            <div className="report-card-head">
              <div>
                <h2 id="report-statement-heading">Member statement</h2>
                <p className="report-note">
                  Contributions, loans and payments for one member — for transparency and
                  barangay filing.
                </p>
              </div>
            </div>

            <label className="field">
              <span>Member</span>
              <select
                value={selectedMemberId}
                onChange={(e) => setSelectedMemberId(e.target.value)}
              >
                <option value="">Select a member…</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.memberNo} · {m.fullName}
                    {m.status === 'inactive' ? ' (inactive)' : ''}
                  </option>
                ))}
              </select>
            </label>
            {membersError ? (
              <div className="banner banner-error" role="alert">
                <span>{membersError}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void loadMembers()}
                >
                  Retry
                </button>
              </div>
            ) : null}

            {!selectedMemberId ? (
              <p className="report-hint">
                Choose a member to see their contributions, loans and payments.
              </p>
            ) : statementLoading ? (
              <div className="report-loading">
                <Spinner label="Loading statement…" />
              </div>
            ) : statementError ? (
              <div className="banner banner-error" role="alert">
                <span>{statementError}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void loadStatement(selectedMemberId)}
                >
                  Retry
                </button>
              </div>
            ) : statement ? (
              <>
                <div className="stat-grid">
                  <div className="stat-card">
                    <span>Contributed</span>
                    <strong>{formatCentavos(statement.totals.contributedCentavos)}</strong>
                  </div>
                  <div className="stat-card">
                    <span>Borrowed</span>
                    <strong>{formatCentavos(statement.totals.loansReceivedCentavos)}</strong>
                  </div>
                  <div className="stat-card">
                    <span>Repaid</span>
                    <strong>{formatCentavos(statement.totals.totalRepaidCentavos)}</strong>
                  </div>
                  <div className="stat-card">
                    <span>Outstanding</span>
                    <strong
                      className={
                        statement.totals.totalOutstandingCentavos > 0 ? 'text-red' : undefined
                      }
                    >
                      {formatCentavos(statement.totals.totalOutstandingCentavos)}
                    </strong>
                  </div>
                </div>
                <p className="report-note">
                  {statement.member.memberNo} · {statement.member.fullName}
                  {statement.member.status === 'inactive' ? ' (inactive)' : ''} · joined{' '}
                  {formatDate(statement.member.joinedOn)} · as of{' '}
                  {formatDate(statement.asOfDate)}
                </p>

                <dl className="report-rows">
                  <ReportRow
                    label="Total contributed"
                    value={formatCentavos(statement.totals.contributedCentavos)}
                  />
                  <ReportRow
                    label="Total loans received"
                    value={formatCentavos(statement.totals.loansReceivedCentavos)}
                  />
                  <ReportRow
                    label="Total repaid"
                    value={formatCentavos(statement.totals.totalRepaidCentavos)}
                  />
                  <ReportRow
                    label="Principal repaid"
                    value={formatCentavos(statement.totals.principalRepaidCentavos)}
                  />
                  <ReportRow
                    label="Interest paid"
                    value={formatCentavos(statement.totals.interestPaidCentavos)}
                  />
                  <ReportRow
                    label="Penalty paid"
                    value={formatCentavos(statement.totals.penaltyPaidCentavos)}
                  />
                  <ReportRow
                    label="Outstanding principal"
                    value={formatCentavos(statement.totals.outstandingPrincipalCentavos)}
                  />
                  <ReportRow
                    label="Outstanding interest"
                    value={formatCentavos(statement.totals.outstandingInterestCentavos)}
                  />
                  <ReportRow
                    label="Outstanding penalty"
                    value={formatCentavos(statement.totals.outstandingPenaltyCentavos)}
                  />
                  <ReportRow
                    label="Total outstanding"
                    value={formatCentavos(statement.totals.totalOutstandingCentavos)}
                    total
                  />
                </dl>

                <h3 className="report-subhead">Loans</h3>
                {statement.loans.length === 0 ? (
                  <p className="report-empty muted">No loans yet.</p>
                ) : (
                  <div className="table-wrap">
                    <table
                      className="schedule-table report-table"
                      aria-label="Member loans"
                    >
                      <thead>
                        <tr>
                          <th>Loan No</th>
                          <th>Status</th>
                          <th>Issued</th>
                          <th className="report-num">Principal</th>
                          <th className="report-num">Outstanding</th>
                        </tr>
                      </thead>
                      <tbody>
                        {statement.loans.slice(0, MAX_STATEMENT_ROWS).map((loan) => {
                          const meta = LOAN_STATUS_META[loan.status];
                          return (
                            <tr key={loan.id}>
                              <td className="mono">{loan.loanNo}</td>
                              <td>
                                <span className="report-badges">
                                  <span className={`pill ${meta.tone}`}>{meta.label}</span>
                                  {loan.isOverdue ? (
                                    <span className="pill pill-red">Overdue</span>
                                  ) : null}
                                </span>
                              </td>
                              <td>{loan.issuedOn ? formatDate(loan.issuedOn) : '—'}</td>
                              <td className="report-num">
                                {formatCentavos(loan.principalCentavos)}
                              </td>
                              <td className="report-num">
                                {formatCentavos(loan.totalOutstandingCentavos)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {statement.loans.length > MAX_STATEMENT_ROWS ? (
                  <p className="report-note">
                    Showing the newest {MAX_STATEMENT_ROWS} of {statement.loans.length} loans —
                    download the CSV for the full statement.
                  </p>
                ) : null}

                <h3 className="report-subhead">Contributions</h3>
                {statement.contributions.length === 0 ? (
                  <p className="report-empty muted">No contributions yet.</p>
                ) : (
                  <div className="table-wrap">
                    <table
                      className="schedule-table report-table"
                      aria-label="Member contributions"
                    >
                      <thead>
                        <tr>
                          <th>Contribution No</th>
                          <th>Date</th>
                          <th className="report-num">Amount</th>
                          <th>Method</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {statement.contributions.slice(0, MAX_STATEMENT_ROWS).map((c) => (
                          <tr key={c.id}>
                            <td className="mono">{c.contributionNo}</td>
                            <td>{formatDate(c.receivedOn)}</td>
                            <td className="report-num">{formatCentavos(c.amountCentavos)}</td>
                            <td>{c.method}</td>
                            <td>
                              <span
                                className={`pill ${c.voidedAt ? 'pill-gray' : 'pill-green'}`}
                              >
                                {c.voidedAt ? 'Voided' : 'Recorded'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {statement.contributions.length > MAX_STATEMENT_ROWS ? (
                  <p className="report-note">
                    Showing the newest {MAX_STATEMENT_ROWS} of {statement.contributions.length}{' '}
                    contributions — download the CSV for the full statement.
                  </p>
                ) : null}

                <h3 className="report-subhead">Payments</h3>
                {statement.payments.length === 0 ? (
                  <p className="report-empty muted">No payments yet.</p>
                ) : (
                  <div className="table-wrap">
                    <table
                      className="schedule-table report-table"
                      aria-label="Member payments"
                    >
                      <thead>
                        <tr>
                          <th>Receipt No</th>
                          <th>Date</th>
                          <th>Loan</th>
                          <th className="report-num">Amount</th>
                          <th>Allocation</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {statement.payments.slice(0, MAX_STATEMENT_ROWS).map((p) => (
                          <tr key={p.id}>
                            <td className="mono">{p.paymentNo}</td>
                            <td>{formatDate(p.receivedOn)}</td>
                            <td className="mono">{p.loanNo}</td>
                            <td className="report-num">{formatCentavos(p.amountCentavos)}</td>
                            <td>{allocationText(p.allocation)}</td>
                            <td>
                              <span
                                className={`pill ${p.voidedAt ? 'pill-gray' : 'pill-green'}`}
                              >
                                {p.voidedAt ? 'Voided' : 'Recorded'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {statement.payments.length > MAX_STATEMENT_ROWS ? (
                  <p className="report-note">
                    Showing the newest {MAX_STATEMENT_ROWS} of {statement.payments.length}{' '}
                    payments — download the CSV for the full statement.
                  </p>
                ) : null}

                <div className="report-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-disabled={exporting !== null}
                    onClick={() =>
                      void handleExport(
                        'member',
                        `/api/reports/export?type=member&memberId=${encodeURIComponent(statement.member.id)}`,
                      )
                    }
                  >
                    {exportLabel('member', 'Download statement CSV')}
                  </button>
                </div>
              </>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
