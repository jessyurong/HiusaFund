import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDateTime } from '../lib/format';
import { ROLE_VALUES, canManageUsers, type Role, type User } from '../../api/_shared/domain';
import Modal from '../components/Modal';
import Spinner from '../components/Spinner';

const ROLE_META: Record<Role, { label: string; tone: string; description: string }> = {
  super_admin: {
    label: 'Super admin',
    tone: 'pill-teal',
    description: 'Full access, including staff accounts and passwords.',
  },
  treasurer: {
    label: 'Treasurer',
    tone: 'pill-green',
    description: 'Finances, loans, payments, settings, members, attendance, and loan requests.',
  },
  secretary: {
    label: 'Secretary',
    tone: 'pill-blue',
    description: 'Members, meeting attendance, and loan requests. Read-only on finances.',
  },
  president: {
    label: 'President',
    tone: 'pill-amber',
    description:
      'Files loan requests for members and reviews, approves, or rejects other officers’ requests. President requests need super admin approval.',
  },
  auditor: {
    label: 'Auditor',
    tone: 'pill-gray',
    description: 'Read-only access to records, reports, and the audit trail.',
  },
};

type ModalState =
  | { type: 'create' }
  | { type: 'edit'; account: User }
  | { type: 'reset'; account: User }
  | { type: 'toggle'; account: User }
  | null;

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export default function UserManagementPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const data = await api<{ users: User[] }>('/api/users');
      if (seq !== requestSeq.current) return;
      setAccounts(data.users);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorText(err, 'Unable to load staff accounts. Check your connection and try again.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 5000);
    return () => clearTimeout(timer);
  }, [flash]);

  const allowed = canManageUsers(user?.role);

  const onSaved = (message: string) => {
    setModal(null);
    setFlash(message);
    void load();
  };

  const handleSelfPasswordReset = async () => {
    setModal(null);
    await logout().catch(() => {});
    navigate('/login', { replace: true });
  };

  if (!allowed) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Staff accounts</h1>
          </div>
        </div>
        <div className="banner banner-ok" role="status">
          Only the super admin can create and manage staff accounts.
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Staff accounts</h1>
          <p className="page-sub">
            Create officer accounts and control who can record transactions.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setModal({ type: 'create' })}
        >
          + Create account
        </button>
      </div>

      {flash ? (
        <div className="banner banner-ok" role="status">
          {flash}
        </div>
      ) : null}

      {error ? (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}

      <section className="card" aria-label="Role permissions">
        <h2>Roles at a glance</h2>
        <dl className="kv">
          {ROLE_VALUES.map((role) => (
            <div className="kv-row" key={role}>
              <dt>
                <span className={`pill ${ROLE_META[role].tone}`}>{ROLE_META[role].label}</span>
              </dt>
              <dd>{ROLE_META[role].description}</dd>
            </div>
          ))}
        </dl>
      </section>

      {loading && accounts.length === 0 ? (
        <div className="card center">
          <Spinner label="Loading staff accounts" />
        </div>
      ) : accounts.length === 0 && !error ? (
        <div className="card empty">
          <p>No staff accounts found.</p>
        </div>
      ) : (
        <div className="stack">
          {accounts.map((account) => {
            const meta = ROLE_META[account.role];
            const isSelf = account.id === user?.id;
            return (
              <article
                className="card"
                key={account.id}
                aria-label={`${account.displayName} account`}
              >
                <div className="report-card-head">
                  <div>
                    <h2>
                      {account.displayName}{' '}
                      <span className="muted" style={{ fontWeight: 400 }}>
                        @{account.username}
                      </span>
                    </h2>
                    <p className="report-note">
                      {account.email} ·{' '}
                      {account.lastLoginAt
                        ? `Last sign-in ${formatDateTime(account.lastLoginAt)}`
                        : 'Never signed in'}
                    </p>
                  </div>
                  <div className="btn-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <span className={`pill ${meta.tone}`}>{meta.label}</span>
                    <span className={`pill ${account.isActive ? 'pill-green' : 'pill-red'}`}>
                      {account.isActive ? 'Active' : 'Disabled'}
                    </span>
                  </div>
                </div>
                <div className="btn-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setModal({ type: 'edit', account })}
                  >
                    Edit profile
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setModal({ type: 'reset', account })}
                  >
                    Reset password
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${account.isActive ? 'btn-danger' : 'btn-primary'}`}
                    disabled={isSelf}
                    title={isSelf ? 'You cannot deactivate your own account' : undefined}
                    onClick={() => setModal({ type: 'toggle', account })}
                  >
                    {account.isActive ? 'Deactivate' : 'Activate'}
                  </button>
                  {isSelf ? <span className="muted">This is your account</span> : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {modal?.type === 'create' ? (
        <AccountFormModal
          mode="create"
          onClose={() => setModal(null)}
          onSaved={(account) => onSaved(`Account for ${account.displayName} created.`)}
        />
      ) : null}

      {modal?.type === 'edit' ? (
        <AccountFormModal
          mode="edit"
          account={modal.account}
          isSelf={modal.account.id === user?.id}
          onClose={() => setModal(null)}
          onSaved={(account) => onSaved(`Updated ${account.displayName}.`)}
        />
      ) : null}

      {modal?.type === 'reset' ? (
        <ResetPasswordModal
          account={modal.account}
          isSelf={modal.account.id === user?.id}
          onClose={() => setModal(null)}
          onSaved={(account) => {
            if (account.id === user?.id) {
              void handleSelfPasswordReset();
            } else {
              onSaved(`Password reset for ${account.displayName}.`);
            }
          }}
        />
      ) : null}

      {modal?.type === 'toggle' ? (
        <ToggleAccountModal
          account={modal.account}
          onClose={() => setModal(null)}
          onSaved={() =>
            onSaved(
              `${modal.account.displayName} was ${
                modal.account.isActive ? 'deactivated' : 'activated'
              }.`,
            )
          }
        />
      ) : null}
    </div>
  );
}

function AccountFormModal({
  mode,
  account,
  isSelf = false,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit';
  account?: User;
  isSelf?: boolean;
  onClose: () => void;
  onSaved: (account: User) => void;
}) {
  const [username, setUsername] = useState(account?.username ?? '');
  const [displayName, setDisplayName] = useState(account?.displayName ?? '');
  const [email, setEmail] = useState(account?.email ?? '');
  const [role, setRole] = useState<Role>(account?.role ?? 'treasurer');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const formId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setError(null);
    if (mode === 'create' && password.length < 8) {
      setPasswordError(
        password.length === 0
          ? 'Enter an initial password.'
          : 'Password must be at least 8 characters.',
      );
      passwordRef.current?.focus();
      return;
    }
    setPasswordError(null);
    submitting.current = true;
    setBusy(true);
    try {
      const payload =
        mode === 'create'
          ? {
              username,
              displayName,
              email: email.trim() || undefined,
              role,
              password,
            }
          : {
              username,
              displayName,
              email: email.trim(),
              role,
            };
      const data = await api<{ user: User }>(
        mode === 'create' ? '/api/users' : `/api/users/${account!.id}`,
        { method: mode === 'create' ? 'POST' : 'PATCH', body: payload },
      );
      onSaved(data.user);
    } catch (err) {
      setError(errorText(err, 'Could not save the account.'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      title={mode === 'create' ? 'Create staff account' : `Edit ${account?.displayName ?? 'account'}`}
      onClose={onClose}
    >
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <form className="stack" onSubmit={submit}>
        <div className="field-row">
          <label className="field">
            <span>Display name *</span>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={200}
              placeholder="e.g. Maria Santos"
              required
              autoFocus
            />
          </label>
          <label className="field">
            <span>Username *</span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              maxLength={254}
              autoComplete="off"
              required
            />
          </label>
        </div>

        <label className="field">
          <span>Email {mode === 'create' ? '(optional)' : ''}</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={254}
            placeholder="Optional — derived from username if blank"
          />
        </label>

        <label className="field">
          <span>Role *</span>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
            disabled={isSelf}
            required
          >
            {ROLE_VALUES.map((value) => (
              <option key={value} value={value}>
                {ROLE_META[value].label} — {ROLE_META[value].description}
              </option>
            ))}
          </select>
          {isSelf ? (
            <span className="muted">You cannot change the role of your own account.</span>
          ) : null}
        </label>

        {mode === 'create' ? (
          <label className="field">
            <span>Initial password *</span>
            <input
              ref={passwordRef}
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setPasswordError(null);
              }}
              minLength={8}
              maxLength={200}
              autoComplete="new-password"
              aria-invalid={passwordError ? true : undefined}
              aria-describedby={`${formId}-password-hint${passwordError ? ` ${formId}-password-error` : ''}`}
              required
            />
            <span id={`${formId}-password-hint`} className="muted">
              At least 8 characters. Share it securely with the officer.
            </span>
            {passwordError ? (
              <span id={`${formId}-password-error`} className="field-error">
                {passwordError}
              </span>
            ) : null}
          </label>
        ) : null}

        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy ? 'Saving…' : mode === 'create' ? 'Create account' : 'Save changes'}
        </button>
      </form>
    </Modal>
  );
}

function ResetPasswordModal({
  account,
  isSelf,
  onClose,
  onSaved,
}: {
  account: User;
  isSelf: boolean;
  onClose: () => void;
  onSaved: (account: User) => void;
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const formId = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setError(null);

    const nextErrors: { password?: string; confirm?: string } = {};
    if (password.length < 8) {
      nextErrors.password =
        password.length === 0
          ? 'Enter a new password.'
          : 'Password must be at least 8 characters.';
    }
    if (!confirm) {
      nextErrors.confirm = 'Confirm the new password.';
    } else if (password !== confirm) {
      nextErrors.confirm = 'Passwords do not match.';
    }
    setFieldErrors(nextErrors);
    if (nextErrors.password) {
      passwordRef.current?.focus();
      return;
    }
    if (nextErrors.confirm) {
      confirmRef.current?.focus();
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      const data = await api<{ user: User }>(`/api/users/${account.id}`, {
        method: 'PATCH',
        body: { password },
      });
      onSaved(data.user);
    } catch (err) {
      setError(errorText(err, 'Could not reset the password.'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title={`Reset password — ${account.displayName}`} onClose={onClose}>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <form className="stack" onSubmit={submit} noValidate>
        <p className="muted">
          Existing signed-in sessions for this account will be signed out.
          {isSelf ? ' You will be signed out after resetting your own password.' : ''}
        </p>
        <label className="field">
          <span>New password *</span>
          <input
            ref={passwordRef}
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setFieldErrors((current) => ({ ...current, password: undefined }));
            }}
            minLength={8}
            maxLength={200}
            autoComplete="new-password"
            aria-invalid={fieldErrors.password ? true : undefined}
            aria-describedby={fieldErrors.password ? `${formId}-new-password-error` : undefined}
            required
            autoFocus
          />
          {fieldErrors.password ? (
            <span id={`${formId}-new-password-error`} className="field-error">
              {fieldErrors.password}
            </span>
          ) : null}
        </label>
        <label className="field">
          <span>Confirm new password *</span>
          <input
            ref={confirmRef}
            type="password"
            value={confirm}
            onChange={(e) => {
              setConfirm(e.target.value);
              setFieldErrors((current) => ({ ...current, confirm: undefined }));
            }}
            minLength={8}
            maxLength={200}
            autoComplete="new-password"
            aria-invalid={fieldErrors.confirm ? true : undefined}
            aria-describedby={fieldErrors.confirm ? `${formId}-confirm-password-error` : undefined}
            required
          />
          {fieldErrors.confirm ? (
            <span id={`${formId}-confirm-password-error`} className="field-error">
              {fieldErrors.confirm}
            </span>
          ) : null}
        </label>
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy ? 'Resetting…' : 'Reset password'}
        </button>
      </form>
    </Modal>
  );
}

function ToggleAccountModal({
  account,
  onClose,
  onSaved,
}: {
  account: User;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const deactivating = account.isActive;

  const submit = async () => {
    if (submitting.current) return;
    setError(null);
    submitting.current = true;
    setBusy(true);
    try {
      const data = await api<{ user: User }>(`/api/users/${account.id}`, {
        method: 'PATCH',
        body: { isActive: !deactivating },
      });
      if (data.user) onSaved();
    } catch (err) {
      setError(errorText(err, 'Could not update the account.'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`${deactivating ? 'Deactivate' : 'Activate'} ${account.displayName}`}
      onClose={onClose}
    >
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="stack">
        <p>
          {deactivating
            ? 'This officer will no longer be able to sign in, and existing sessions will be revoked. Their past records stay attached to their name.'
            : 'This officer will be able to sign in again with their existing password.'}
        </p>
        <div className="confirm-row">
          <button
            type="button"
            className={`btn ${deactivating ? 'btn-danger' : 'btn-primary'}`}
            aria-disabled={busy}
            onClick={() => void submit()}
          >
            {busy ? 'Saving…' : deactivating ? 'Yes, deactivate' : 'Yes, activate'}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-disabled={busy}
          >
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}
