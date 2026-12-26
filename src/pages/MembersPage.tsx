import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../lib/format';
import { canManageMembers, type Member } from '../../api/_shared/domain';
import MemberModal from '../components/MemberModal';
import Spinner from '../components/Spinner';
import { AttendanceCount, AttendancePill } from '../components/AttendanceSummaryView';

type StatusFilter = '' | 'active' | 'inactive';
type ModalState =
  | { mode: 'create' }
  | { mode: 'edit'; member: Member }
  | { mode: 'view'; member: Member }
  | null;

export default function MembersPage() {
  const { user } = useAuth();
  const canWrite = canManageMembers(user?.role);

  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // Debounced term sent to the API; the input keeps the raw keystrokes.
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('');
  const [modal, setModal] = useState<ModalState>(null);
  const [flash, setFlash] = useState<string | null>(null);

  // debounce keystrokes before hitting the API
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t);
  }, [flash]);

  const requestSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (status) qs.set('status', status);
      const data = await api<{ members: Member[] }>(`/api/members?${qs}`);
      if (seq !== requestSeq.current) return;
      setMembers(data.members);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err instanceof ApiError ? err.message : 'Unable to load members. Check your connection and try again.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [debouncedSearch, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const openMember = (member: Member) => {
    setModal(canWrite ? { mode: 'edit', member } : { mode: 'view', member });
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Members</h1>
          <p className="page-sub">
            {loading && members.length === 0
              ? 'Loading…'
              : error && members.length === 0
                ? 'Unable to load members'
                : `${members.length} member${members.length === 1 ? '' : 's'}`}
          </p>
        </div>
        {canWrite ? (
          <button type="button" className="btn btn-primary" onClick={() => setModal({ mode: 'create' })}>
            + Add member
          </button>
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
            aria-disabled={loading}
            onClick={() => {
              if (!loading) void load();
            }}
          >
            Retry
          </button>
        </div>
      ) : null}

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
            placeholder="Search name, member no. or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search members"
          />
        </div>
        <div className="chips" role="group" aria-label="Filter by status">
          {(
            [
              { value: '', label: 'All' },
              { value: 'active', label: 'Active' },
              { value: 'inactive', label: 'Inactive' },
            ] as const
          ).map((f) => (
            <button
              key={f.value || 'all'}
              type="button"
              className={`chip ${status === f.value ? 'chip-on' : ''}`}
              onClick={() => setStatus(f.value)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {loading && members.length === 0 ? (
        <div className="card center" aria-busy="true">
          <Spinner label="Loading members…" />
        </div>
      ) : error && members.length === 0 ? null : members.length === 0 ? (
        <div className="card empty">
          <p>{debouncedSearch || status ? 'No members match your search or filter.' : 'No members yet.'}</p>
          {debouncedSearch || status ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setSearch('');
                setDebouncedSearch('');
                setStatus('');
              }}
            >
              Clear search and filters
            </button>
          ) : canWrite ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setModal({ mode: 'create' })}
            >
              + Add the first member
            </button>
          ) : null}
        </div>
      ) : (
        <>
          {loading ? (
            <p className="loading-note" role="status">
              Refreshing members…
            </p>
          ) : null}
          <ul className="member-list" aria-busy={loading}>
          {members.map((m) => (
            <li key={m.id}>
              <div className="member-card member-card-interactive">
                <div className="member-main">
                  <span className="m-no">{m.memberNo}</span>
                  <h3>
                    <button
                      type="button"
                      className="member-card-open"
                      onClick={() => openMember(m)}
                    >
                      {m.fullName}
                    </button>
                  </h3>
                  <p className="m-meta">
                    {m.phone ? (
                      <a className="member-phone-link" href={`tel:${m.phone}`}>
                        {m.phone}
                      </a>
                    ) : (
                      'No phone number'
                    )}
                    {' · joined '}
                    {formatDate(m.joinedOn)}
                  </p>
                  <div className="attendance-mini">
                    <AttendancePill summary={m.attendance} />
                    <AttendanceCount summary={m.attendance} />
                  </div>
                </div>
                <div className="member-side">
                  <span className={`pill ${m.status === 'active' ? 'pill-green' : 'pill-gray'}`}>
                    {m.status}
                  </span>
                  <span className="chevron" aria-hidden>
                    ›
                  </span>
                </div>
              </div>
            </li>
          ))}
        </ul>
        </>
      )}

      {modal ? (
        <MemberModal
          key={modal.mode === 'create' ? 'create' : modal.member.id + modal.mode}
          mode={modal.mode}
          member={modal.mode === 'create' ? undefined : modal.member}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            setModal(null);
            setFlash(message);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
