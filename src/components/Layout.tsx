import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api, ApiError } from '../lib/api';
import { useDialogFocus } from '../lib/useDialogFocus';
import { LOAN_REQUESTS_CHANGED_EVENT } from '../lib/events';
import {
  canAccessLoanRequests,
  canManageUsers,
  canReviewLoanRequests,
  type Role,
} from '../../api/_shared/domain';
import InstallBanner from './InstallBanner';

const ROLE_LABELS: Record<Role, string> = {
  treasurer: 'Treasurer',
  secretary: 'Secretary',
  president: 'President',
  auditor: 'Auditor',
  super_admin: 'Super admin',
};

const ROLE_TONES: Record<Role, string> = {
  super_admin: 'pill-teal',
  president: 'pill-amber',
  treasurer: 'pill-green',
  secretary: 'pill-blue',
  auditor: 'pill-gray',
};

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/members': 'Members',
  '/loans': 'Loans',
  '/finances': 'Finances',
  '/attendance': 'Attendance',
  '/reports': 'Reports',
  '/settings': 'Settings',
  '/loan-requests': 'Loan requests',
  '/audit': 'Audit trail',
  '/users': 'Staff accounts',
  '/about': 'About',
};

type NavIconName =
  | 'dashboard'
  | 'members'
  | 'loans'
  | 'finances'
  | 'attendance'
  | 'reports'
  | 'settings'
  | 'audit'
  | 'users'
  | 'loan-requests'
  | 'about';

type NavItem = {
  to: string;
  label: string;
  icon: NavIconName;
  end?: boolean;
};

type NavGroup = {
  label: string;
  items: NavItem[];
};

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ to: '/', label: 'Dashboard', icon: 'dashboard', end: true }],
  },
  {
    label: 'Membership',
    items: [
      { to: '/members', label: 'Members', icon: 'members' },
      { to: '/attendance', label: 'Attendance', icon: 'attendance' },
    ],
  },
  {
    label: 'Finance',
    items: [
      { to: '/finances', label: 'Finances', icon: 'finances' },
      { to: '/loans', label: 'Loans', icon: 'loans' },
      { to: '/loan-requests', label: 'Loan requests', icon: 'loan-requests' },
    ],
  },
  {
    label: 'Reports & oversight',
    items: [
      { to: '/reports', label: 'Reports', icon: 'reports' },
      { to: '/audit', label: 'Audit trail', icon: 'audit' },
    ],
  },
  {
    label: 'Administration',
    items: [{ to: '/settings', label: 'Settings', icon: 'settings' }],
  },
  {
    label: 'Help',
    items: [{ to: '/about', label: 'About', icon: 'about' }],
  },
];

function NavIcon({ name }: { name: NavIconName }) {
  const props = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };

  switch (name) {
    case 'dashboard':
      return (
        <svg {...props}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    case 'members':
      return (
        <svg {...props}>
          <circle cx="9" cy="8" r="3.2" />
          <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
          <circle cx="17" cy="9" r="2.4" />
          <path d="M16 14.5a4.5 4.5 0 0 1 4.5 5.5" />
        </svg>
      );
    case 'loans':
      return (
        <svg {...props}>
          <rect x="3" y="6" width="18" height="13" rx="2" />
          <path d="M3 10h18" />
          <circle cx="16.5" cy="14.5" r="1" />
        </svg>
      );
    case 'finances':
      return (
        <svg {...props}>
          <path d="M4 19V9" />
          <path d="M10 19V5" />
          <path d="M16 19v-7" />
          <path d="M22 19H2" />
        </svg>
      );
    case 'attendance':
      return (
        <svg {...props}>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M8 3v4M16 3v4M3 10h18" />
          <path d="m9 15 2 2 4-4" />
        </svg>
      );
    case 'reports':
      return (
        <svg {...props}>
          <path d="M6 3h9l5 5v13H6z" />
          <path d="M14 3v5h5" />
          <path d="M9 13h6M9 17h6" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.5 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.5a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.1 1.51 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 .6 1 1.7 1.7 0 0 0 1.1.4H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.1z" />
        </svg>
      );
    case 'audit':
      return (
        <svg {...props}>
          <path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case 'users':
      return (
        <svg {...props}>
          <circle cx="10" cy="8" r="3.2" />
          <path d="M4 20a6 6 0 0 1 12 0" />
          <path d="M16 5.5a3 3 0 0 1 0 5.8M17 14.5a5 5 0 0 1 3.5 5.5" />
        </svg>
      );
    case 'loan-requests':
      return (
        <svg {...props}>
          <path d="M7 3h7l4 4v14H7z" />
          <path d="M14 3v4h4" />
          <path d="M10 12h5M10 16h5" />
        </svg>
      );
    case 'about':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <path d="M12 7.5h.01" />
        </svg>
      );
  }
}

export default function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [pendingLoanRequests, setPendingLoanRequests] = useState(0);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const initialRouteRef = useRef(true);

  const canReviewLoans = canReviewLoanRequests(user?.role);
  const canAccessLoans = canAccessLoanRequests(user?.role);
  const canManageStaff = canManageUsers(user?.role);
  const navGroups: NavGroup[] = NAV_GROUPS.map((group) => {
    if (group.label === 'Finance' && !canAccessLoans) {
      return { ...group, items: group.items.filter((item) => item.to !== '/loan-requests') };
    }
    if (group.label === 'Administration' && canManageStaff) {
      return {
        ...group,
        items: [
          ...group.items,
          { to: '/users', label: 'Staff accounts', icon: 'users' as const },
        ],
      };
    }
    return group;
  }).filter((group) => group.items.length > 0);

  useEffect(() => {
    if (!canReviewLoans || !user?.id) {
      setPendingLoanRequests(0);
      return;
    }

    let cancelled = false;
    let requestSeq = 0;

    const refreshBadge = async () => {
      const seq = ++requestSeq;
      try {
        const data = await api<{ count: number }>('/api/loan-requests/badge');
        if (cancelled || seq !== requestSeq) return;
        const count = Number(data.count);
        setPendingLoanRequests(Number.isFinite(count) && count > 0 ? Math.floor(count) : 0);
      } catch {
        // Keep the last known count; the next poll or focus will retry.
      }
    };

    void refreshBadge();
    const interval = window.setInterval(() => void refreshBadge(), 10_000);
    const onFocus = () => void refreshBadge();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refreshBadge();
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(LOAN_REQUESTS_CHANGED_EVENT, onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(LOAN_REQUESTS_CHANGED_EVENT, onFocus);
    };
  }, [canReviewLoans, user?.id]);

  useEffect(() => {
    setMenuOpen(false);
    document.title = `${ROUTE_TITLES[location.pathname] ?? 'Hiusa Fund'} — Hiusa Fund`;
    if (initialRouteRef.current) {
      initialRouteRef.current = false;
      return;
    }
    window.scrollTo(0, 0);
    const timer = window.setTimeout(() => mainRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    document.body.classList.add('sidebar-open-lock');
    return () => {
      document.body.classList.remove('sidebar-open-lock');
    };
  }, [menuOpen]);

  const closeMenu = () => {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  };

  useDialogFocus(sidebarRef, {
    active: menuOpen,
    initialFocusRef: closeButtonRef,
    restoreFocusRef: menuButtonRef,
    onEscape: closeMenu,
  });

  const handleLogout = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    try {
      await logout();
    } catch (err) {
      setSignOutError(
        err instanceof ApiError ? err.message : 'Unable to sign out. Try again.',
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <aside
        id="app-sidebar"
        ref={sidebarRef}
        className={`sidebar${menuOpen ? ' sidebar-open' : ''}`}
        aria-label="Sidebar navigation"
        tabIndex={-1}
      >
        <div className="sidebar-head">
          <Link to="/" className="brand sidebar-brand" onClick={() => setMenuOpen(false)}>
            <span className="brand-mark" aria-hidden>
              <img src="/hiusafund-mark.png" alt="" width={36} height={36} />
            </span>
            <span className="brand-name">
              Hiusa Fund
              <small>Revolving fund · Purok livelihood</small>
            </span>
          </Link>
          <button
            ref={closeButtonRef}
            type="button"
            className="sidebar-close"
            aria-label="Close navigation"
            onClick={closeMenu}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              aria-hidden
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Main">
          {navGroups.map((group) => (
            <div className="sidebar-group" key={group.label}>
              <p className="sidebar-label">{group.label}</p>
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
                  onClick={() => setMenuOpen(false)}
                >
                  <NavIcon name={item.icon} />
                  <span>{item.label}</span>
                  {item.to === '/loan-requests' && canReviewLoans && pendingLoanRequests > 0 ? (
                    <span
                      className="sidebar-badge"
                      aria-label={`${pendingLoanRequests} pending loan request${
                        pendingLoanRequests === 1 ? '' : 's'
                      } awaiting approval`}
                      title={`${pendingLoanRequests} pending loan request${
                        pendingLoanRequests === 1 ? '' : 's'
                      } awaiting approval`}
                    >
                      {pendingLoanRequests > 99 ? '99+' : pendingLoanRequests}
                    </span>
                  ) : null}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-user">
            <span className="sidebar-user-name">{user?.displayName}</span>
            <span className="sidebar-user-meta">
              {user?.username ? <span className="sidebar-username">@{user.username}</span> : null}
              <span className={`pill ${user?.role ? ROLE_TONES[user.role] : 'pill-gray'}`}>
                {user?.role ? ROLE_LABELS[user.role] : ''}
              </span>
            </span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm sidebar-signout"
            aria-disabled={signingOut}
            aria-busy={signingOut}
            onClick={() => void handleLogout()}
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      {menuOpen ? (
        <button
          type="button"
          className="sidebar-backdrop"
          data-dialog-backdrop
          aria-label="Close navigation"
          tabIndex={-1}
          onClick={closeMenu}
        />
      ) : null}

      <div className="app-main">
        <header className="mobile-topbar">
          <button
            ref={menuButtonRef}
            type="button"
            className="menu-btn"
            aria-label="Open navigation"
            aria-controls="app-sidebar"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              aria-hidden
            >
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <Link to="/" className="brand mobile-brand">
            <span className="brand-mark" aria-hidden>
              <img src="/hiusafund-mark.png" alt="" width={30} height={30} />
            </span>
            <span className="brand-name">Hiusa Fund</span>
          </Link>
          {user?.role ? (
            <span className={`pill mobile-role-pill ${ROLE_TONES[user.role]}`}>
              {ROLE_LABELS[user.role]}
            </span>
          ) : null}
        </header>

        <main ref={mainRef} className="main" id="main-content" tabIndex={-1}>
          <InstallBanner />
          {signOutError ? (
            <div className="banner banner-error" role="alert">
              <span>{signOutError}</span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-disabled={signingOut}
                onClick={() => void handleLogout()}
              >
                Retry
              </button>
            </div>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}
