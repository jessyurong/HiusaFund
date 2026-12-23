import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatDateTime } from '../lib/format';
import { manilaToday } from '../../api/_shared/dates';
import { formatCentavos } from '../../api/_shared/money';
import { canManageSettings, type Settings } from '../../api/_shared/domain';
import Spinner from '../components/Spinner';

interface FormState {
  effectiveFrom: string;
  interestRatePct: string;
  penaltyRatePct: string;
  graceDays: string;
  maxLoanPesos: string;
  attendanceRequiredCount: string;
  attendanceWindowSize: string;
  countLateAsPresent: boolean;
  countExcusedAsPresent: boolean;
  note: string;
}

function formFromSettings(s: Settings | null): FormState {
  return {
    effectiveFrom: manilaToday(),
    interestRatePct: s ? String(s.interestRatePct) : '5',
    penaltyRatePct: s ? String(s.penaltyRatePct) : '3',
    graceDays: s ? String(s.graceDays) : '3',
    maxLoanPesos: s ? String(s.maxLoanCentavos / 100) : '10000',
    attendanceRequiredCount: s ? String(s.attendanceRequiredCount) : '4',
    attendanceWindowSize: s ? String(s.attendanceWindowSize) : '5',
    countLateAsPresent: s?.countLateAsPresent ?? false,
    countExcusedAsPresent: s?.countExcusedAsPresent ?? false,
    note: '',
  };
}

function attendanceRuleText(s: Settings): string {
  return `Attend ${s.attendanceRequiredCount} of the last ${s.attendanceWindowSize} meetings · Late ${
    s.countLateAsPresent ? 'counts' : 'does not count'
  } · Excused ${s.countExcusedAsPresent ? 'counts' : 'does not count'}`;
}

export default function SettingsPage() {
  const { user } = useAuth();
  const canWrite = canManageSettings(user?.role);

  const [settings, setSettings] = useState<Settings | null>(null);
  const [history, setHistory] = useState<Settings[]>([]);
  const [asOfDate, setAsOfDate] = useState(manilaToday());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => formFromSettings(null));
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const submittingRef = useRef(false);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const data = await api<{
        settings: Settings | null;
        history: Settings[];
        asOfDate: string;
      }>('/api/settings');
      if (seq !== requestSeq.current) return;
      setSettings(data.settings);
      setHistory(data.history);
      setAsOfDate(data.asOfDate);
      setForm(formFromSettings(data.settings));
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err instanceof ApiError ? err.message : 'Could not load settings.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(t);
  }, [flash]);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setFormError(null);

    const required = Number(form.attendanceRequiredCount);
    const windowSize = Number(form.attendanceWindowSize);
    if (
      !Number.isInteger(required) ||
      !Number.isInteger(windowSize) ||
      required < 1 ||
      windowSize < 1 ||
      windowSize > 24 ||
      required > windowSize
    ) {
      setFormError(
        'Attendance numbers must be whole numbers: the window must be 1 to 24 and the required count cannot exceed the window.',
      );
      return;
    }

    submittingRef.current = true;
    setBusy(true);
    try {
      const data = await api<{ settings: Settings }>('/api/settings', {
        method: 'POST',
        body: {
          effectiveFrom: form.effectiveFrom,
          interestRatePct: form.interestRatePct,
          penaltyRatePct: form.penaltyRatePct,
          graceDays: form.graceDays,
          maxLoanPesos: form.maxLoanPesos,
          attendanceRequiredCount: form.attendanceRequiredCount,
          attendanceWindowSize: form.attendanceWindowSize,
          countLateAsPresent: form.countLateAsPresent,
          countExcusedAsPresent: form.countExcusedAsPresent,
          note: form.note,
        },
      });
      setSettings(data.settings);
      setFlash(`Settings saved (effective ${formatDate(data.settings.effectiveFrom)}).`);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not save settings.');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-sub">
            {loading && !settings
              ? 'Loading…'
              : error && !settings
                ? 'Could not load settings'
                : `Current version as of ${formatDate(asOfDate)} · changes apply to new loans only`}
          </p>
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
            disabled={loading}
            onClick={() => void load()}
          >
            Retry
          </button>
        </div>
      ) : null}

      {loading && !settings && !error ? (
        <div className="card center" aria-busy="true">
          <Spinner label="Loading settings…" />
        </div>
      ) : null}

      {settings ? (
        <div className="card">
          <div className="settings-current-head">
            <h2>Current settings</h2>
            <span className="pill pill-teal">Effective {formatDate(settings.effectiveFrom)}</span>
          </div>
          <dl className="kv">
            <dt>Interest rate</dt>
            <dd>{settings.interestRatePct}% flat</dd>
            <dt>Penalty rate</dt>
            <dd>{settings.penaltyRatePct}% per month</dd>
            <dt>Grace days</dt>
            <dd>{settings.graceDays}</dd>
            <dt>Maximum loan</dt>
            <dd>{formatCentavos(settings.maxLoanCentavos)}</dd>
            <dt>Attendance rule</dt>
            <dd>{attendanceRuleText(settings)}</dd>
            <dt>Note</dt>
            <dd>{settings.note || '—'}</dd>
            <dt>Saved</dt>
            <dd>{formatDateTime(settings.createdAt)}</dd>
          </dl>
        </div>
      ) : !loading && !error ? (
        <div className="card empty">
          <p>No settings have been saved yet.</p>
        </div>
      ) : null}

      {canWrite ? (
        <form onSubmit={submit} className="card stack">
          <div>
            <h2>Save a new settings version</h2>
            <p className="muted">
              Existing loans keep their original rates and limits. Saving adds a version to the
              history below.
            </p>
          </div>

          {formError ? (
            <div className="banner banner-error" role="alert">
              {formError}
            </div>
          ) : null}

          <div className="field-row">
            <label className="field">
              <span>Effective date *</span>
              <input
                type="date"
                value={form.effectiveFrom}
                onChange={(e) => update('effectiveFrom', e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span>Interest rate (% flat) *</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min="0"
                max="100"
                value={form.interestRatePct}
                onChange={(e) => update('interestRatePct', e.target.value)}
                required
              />
            </label>
          </div>

          <div className="field-row">
            <label className="field">
              <span>Penalty rate (% per month) *</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min="0"
                max="100"
                value={form.penaltyRatePct}
                onChange={(e) => update('penaltyRatePct', e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span>Grace days *</span>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                min="0"
                max="365"
                value={form.graceDays}
                onChange={(e) => update('graceDays', e.target.value)}
                required
              />
            </label>
          </div>

          <label className="field">
            <span>Maximum loan (₱) *</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              value={form.maxLoanPesos}
              onChange={(e) => update('maxLoanPesos', e.target.value)}
              required
            />
          </label>

          <div className="settings-subhead">
            <h3>Attendance requirement</h3>
            <p className="muted">
              Applied when issuing a loan. Missing attendance records count as absent.
            </p>
          </div>

          <div className="field-row">
            <label className="field">
              <span>Required attended meetings *</span>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                min="1"
                max="24"
                value={form.attendanceRequiredCount}
                onChange={(e) => update('attendanceRequiredCount', e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span>Look at last N meetings *</span>
              <input
                type="number"
                inputMode="numeric"
                step="1"
                min="1"
                max="24"
                value={form.attendanceWindowSize}
                onChange={(e) => update('attendanceWindowSize', e.target.value)}
                required
              />
            </label>
          </div>

          <div className="check-group">
            <label className="check-field">
              <input
                type="checkbox"
                checked={form.countLateAsPresent}
                onChange={(e) => update('countLateAsPresent', e.target.checked)}
              />
              <span>
                Count <strong>late</strong> arrivals toward attendance
              </span>
            </label>
            <label className="check-field">
              <input
                type="checkbox"
                checked={form.countExcusedAsPresent}
                onChange={(e) => update('countExcusedAsPresent', e.target.checked)}
              />
              <span>
                Count <strong>excused</strong> absences toward attendance
              </span>
            </label>
          </div>

          <label className="field">
            <span>Change note</span>
            <textarea
              value={form.note}
              onChange={(e) => update('note', e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="Why was this version saved?"
            />
          </label>

          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Saving…' : 'Save new settings version'}
          </button>
        </form>
      ) : (
        <div className="banner banner-ok" role="status">
          Only the treasurer or super admin can change settings. You can review the current values and history.
        </div>
      )}

      <div className="settings-history">
        <h2>Version history</h2>
        {history.length === 0 ? (
          <p className="muted">No settings versions recorded yet.</p>
        ) : (
          <ul className="history-list">
            {history.map((version) => (
              <li key={version.id} className="card settings-version">
                <div className="audit-top">
                  <strong>Effective {formatDate(version.effectiveFrom)}</strong>
                  <time dateTime={version.createdAt}>{formatDateTime(version.createdAt)}</time>
                </div>
                <p className="muted">
                  {version.id === settings?.id ? 'Current version · ' : ''}
                  {version.note || 'No change note'}
                </p>
                <dl className="kv">
                  <dt>Rates & limits</dt>
                  <dd>
                    {version.interestRatePct}% interest · {version.penaltyRatePct}% penalty/mo ·{' '}
                    {version.graceDays} grace days · max{' '}
                    {formatCentavos(version.maxLoanCentavos)}
                  </dd>
                  <dt>Attendance</dt>
                  <dd>{attendanceRuleText(version)}</dd>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
