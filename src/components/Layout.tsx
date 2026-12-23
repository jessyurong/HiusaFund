import { useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import { canManage, type Role } from '../../api/_shared/domain';

const ROLE_LABELS: Record<Role, string> = {
  treasurer: 'Treasurer',
  auditor: 'Auditor',
  super_admin: 'Super admin',
};

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/members', label: 'Members' },
  { to: '/loans', label: 'Loans' },
  { to: '/finances', label: 'Finances' },
  { to: '/attendance', label: 'Attendance' },
  { to: '/reports', label: 'Reports' },
  { to: '/settings', label: 'Settings' },
  { to: '/audit', label: 'Audit' },
];

export default function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const handleLogout = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    try {
      await logout();
    } catch (err) {
      setSignOutError(
        err instanceof ApiError ? err.message : 'Could not sign out. Please try again.',
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <img src="/hiusafund-mark.png" alt="" width={34} height={34} />
          </span>
          <span className="brand-name">
            Hiusa Fund
            <small>Revolving fund · Purok livelihood</small>
          </span>
        </div>

        <nav className="topnav" aria-label="Main">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => (isActive ? 'active' : undefined)}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="who">
          <span className="who-name">{user?.displayName}</span>
          <span className={`pill ${canManage(user?.role) ? 'pill-teal' : 'pill-blue'}`}>
            {user?.role ? ROLE_LABELS[user.role] : ''}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={signingOut}
            aria-busy={signingOut}
            onClick={() => void handleLogout()}
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      <main className="main">
        {signOutError ? (
          <div className="banner banner-error" role="alert">
            <span>{signOutError}</span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={signingOut}
              onClick={() => void handleLogout()}
            >
              Retry
            </button>
          </div>
        ) : null}
        {children}
      </main>

      <nav className="bottomnav" aria-label="Main">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => (isActive ? 'active' : undefined)}
          >
            {item.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
