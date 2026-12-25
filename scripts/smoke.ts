// End-to-end smoke test: embedded Postgres → migrate → seed → real HTTP calls
// against the actual Vercel handlers.
//
//   npm run smoke

import assert from 'node:assert/strict';
import pg from 'pg';
import { hash } from '@node-rs/argon2';
import { addDays, addMonths } from '../api/_shared/dates';
import {
  assessSchedulePenalties,
  computeLoanBalances,
  type InstallmentState,
} from '../api/_shared/finance';
import { computeAgingBuckets } from '../api/_shared/reports';
import { startLocalDb } from './local-db';

interface CallResult {
  status: number;
  json: Record<string, any>;
  headers: Headers;
  text: string;
}

function manilaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function main() {
  // ---- environment ----
  const db = await startLocalDb();
  process.env.DATABASE_URL = db.url;
  process.env.SESSION_SECRET = 'test-secret-0123456789abcdef';
  process.env.ADMIN_EMAIL = 'treasurer@hiusa.test';
  process.env.ADMIN_PASSWORD = 'treasurer-pass-1';
  process.env.ADMIN_USERNAME = 'jessie yurong';
  process.env.ADMIN_NAME = 'Treasurer Test';
  delete process.env.VERCEL; // local http → no Secure flag expected

  // Import AFTER env is set: api/_lib/db.ts builds its pool at module load.
  const { runMigrations } = await import('../db/migrate');
  const { runSeed } = await import('../db/seed');
  const { startTestServer } = await import('./server');

  await runMigrations(db.url);
  await runSeed(db.url);

  const server = await startTestServer(4310);
  const base = server.url;

  const sql = new pg.Client({ connectionString: db.url });
  await sql.connect();

  let passed = 0;
  const ok = (name: string) => {
    passed += 1;
    console.log(`  ok  ${name}`);
  };

  const call = async (
    path: string,
    opts: { method?: string; body?: unknown; cookie?: string } = {},
  ): Promise<CallResult> => {
    const res = await fetch(base + path, {
      method: opts.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* keep {} */
    }
    return { status: res.status, json, headers: res.headers, text };
  };

  try {
    // ---------- auth ----------
    let r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'jessie yurong', password: '' },
    });
    assert.equal(r.status, 400, 'empty password → 400');
    ok('login rejects empty password (400)');

    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'jessie yurong', password: 'wrong-password' },
    });
    assert.equal(r.status, 401, 'wrong password → 401');
    const failed = await sql.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.login_failed'`,
    );
    assert.ok(failed.rows[0].n >= 1, 'failed login audited');
    ok('wrong password rejected (401) and audited');

    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'jessie yurong', password: 'treasurer-pass-1' },
    });
    assert.equal(r.status, 200, 'good password → 200');
    assert.equal(r.json.user.role, 'super_admin');
    assert.equal(r.json.user.username, 'jessie yurong');
    assert.ok(Number.isFinite(Date.parse(r.json.user.createdAt)), 'login returns valid createdAt');
    const setCookie = r.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes('HttpOnly'), 'cookie is HttpOnly');
    assert.ok(setCookie.includes('SameSite=Strict'), 'cookie is SameSite=Strict');
    assert.ok(setCookie.includes('Path=/'), 'cookie path is /');
    const cookie = setCookie.split(';')[0];
    const token = decodeURIComponent(cookie.split('=')[1]);
    ok('login succeeds; session cookie is HttpOnly + SameSite=Strict + Path=/');

    // Rotating ADMIN_PASSWORD must update the existing row, not 401 forever.
    await sql.query('UPDATE users SET password_hash = $1 WHERE lower(email) = lower($2)', [
      await hash('rotated-pass-1'),
      'treasurer@hiusa.test',
    ]);
    process.env.ADMIN_PASSWORD = 'rotated-pass-1';
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'jessie yurong', password: 'rotated-pass-1' },
    });
    assert.equal(r.status, 200, 'rotated ADMIN_PASSWORD logs in (stale row must update)');
    ok('rotating ADMIN_PASSWORD updates the existing admin row');

    // With ADMIN_* configured, the old temporary admin/admin@123 bootstrap must
    // no longer be usable.
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin_bootstrap', password: 'admin@123' },
    });
    assert.equal(r.status, 401, 'temporary bootstrap admin_bootstrap/admin@123 disabled once ADMIN_* is configured');
    ok('temporary bootstrap admin_bootstrap/admin@123 disabled after ADMIN_USERNAME/ADMIN_EMAIL is configured');

    // session token is stored hashed, never in the clear
    const sess = await sql.query('SELECT token_hash FROM sessions ORDER BY created_at DESC');
    assert.ok(sess.rows.length >= 1);
    assert.match(sess.rows[0].token_hash, /^[0-9a-f]{64}$/, 'stored hash is sha256 hex');
    assert.notEqual(sess.rows[0].token_hash, token, 'raw token not stored');
    ok('session token stored as HMAC, not in the clear');

    r = await call('/api/auth/me', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.email, 'treasurer@hiusa.test');
    assert.equal(r.json.user.username, 'jessie yurong');
    ok('GET /api/auth/me returns the signed-in user with username');

    r = await call('/api/auth/me');
    assert.equal(r.status, 401, 'me without cookie → 401');
    r = await call('/api/members');
    assert.equal(r.status, 401, 'members without cookie → 401');
    r = await call('/api/members', { method: 'POST', body: { fullName: 'X' } });
    assert.equal(r.status, 401, 'create without cookie → 401');
    r = await call('/api/auth/me', { cookie: 'hf_session=%E0%A4%A' });
    assert.equal(r.status, 401, 'malformed cookie → 401, not 500');
    ok('every endpoint rejects unauthenticated/malformed requests (401)');

    // password hashing format
    const admin = await sql.query(`SELECT password_hash FROM users WHERE email = $1`, [
      'treasurer@hiusa.test',
    ]);
    assert.match(admin.rows[0].password_hash, /^\$argon2/, 'argon2 hash');
    assert.notEqual(admin.rows[0].password_hash, 'treasurer-pass-1');
    ok('password stored as argon2 hash');

    // ---------- members ----------
    r = await call('/api/members', {
      method: 'POST',
      cookie,
      body: {
        fullName: 'Juan Dela Cruz',
        phone: '09171234567',
        address: 'Purok 3, Mabini',
        joinedOn: manilaToday(),
        notes: 'Sari-sari store',
      },
    });
    assert.equal(r.status, 201, 'create member → 201');
    assert.equal(r.json.member.memberNo, 'M-0001');
    assert.equal(r.json.member.status, 'active');
    assert.equal(r.json.member.joinedOn, manilaToday(), 'joined_on stays a Manila date string');
    const juanId = r.json.member.id;
    ok('treasurer creates member (M-0001, Manila date round-trip)');

    r = await call('/api/members', {
      method: 'POST',
      cookie,
      body: { fullName: 'Maria Santos', phone: '09189876543' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.member.memberNo, 'M-0002', 'sequence increments');
    assert.equal(r.json.member.joinedOn, manilaToday(), 'joined_on defaults to Manila today');
    const mariaId = r.json.member.id;
    ok('second member gets M-0002 with default joined date');

    r = await call('/api/collectibles?limit=200', { cookie });
    assert.equal(r.status, 200);
    const membershipFees = r.json.collectibles.filter(
      (c: { source: string }) => c.source === 'membership_fee',
    );
    assert.equal(membershipFees.length, 2, 'membership fee auto-charged for each new member');
    assert.equal(membershipFees[0].category, 'membership_fee');
    assert.equal(membershipFees[0].amountCentavos, 2500);
    assert.equal(membershipFees[0].chargedOn, manilaToday());
    assert.equal(membershipFees[1].amountCentavos, 2500);
    ok('new members auto-charged ₱25 membership fee as collectible');

    r = await call('/api/members?search=juan', { cookie });
    assert.equal(r.json.members.length, 1);
    r = await call('/api/members?search=0917', { cookie });
    assert.equal(r.json.members.length, 1, 'search matches phone fragment');
    r = await call('/api/members?search=zzzz', { cookie });
    assert.equal(r.json.members.length, 0);
    r = await call('/api/members?search=%25', { cookie });
    assert.equal(r.json.members.length, 0, 'literal % wildcard does not match all members');
    r = await call('/api/members?status=inactive', { cookie });
    assert.equal(r.json.members.length, 0);
    r = await call('/api/members?status=active', { cookie });
    assert.equal(r.json.members.length, 2);
    r = await call('/api/members?search=active', { cookie });
    assert.equal(r.status, 200, 'members search works');
    r = await call('/api/members?limit=2.5', { cookie });
    assert.equal(r.status, 200, 'fractional member limit falls back safely');
    ok('search (name/phone) and status filters work');

    // ---------- member edits + audit ----------
    r = await call(`/api/members/${juanId}`, {
      method: 'PATCH',
      cookie,
      body: { fullName: 'Juan Dela Cruz Jr.' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.changed, true);
    assert.equal(r.json.member.fullName, 'Juan Dela Cruz Jr.');
    ok('treasurer edits member name');

    r = await call(`/api/members/${juanId}`, {
      method: 'PATCH',
      cookie,
      body: { status: 'inactive' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.status, 'inactive');
    ok('treasurer deactivates member');

    r = await call(`/api/members/${juanId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.fullName, 'Juan Dela Cruz Jr.');
    const actions = r.json.audit.map((a: { action: string }) => a.action);
    assert.ok(actions.includes('member.create'), 'audit has member.create');
    assert.ok(actions.includes('member.update'), 'audit has member.update');
    assert.ok(actions.includes('member.deactivate'), 'audit has member.deactivate');
    assert.ok(
      r.json.audit.every(
        (a: { createdAt: string; actorLabel: string | null }) =>
          typeof a.createdAt === 'string' && typeof a.actorLabel === 'string',
      ),
      'member audit rows are camelCase with actor labels',
    );
    ok('member detail returns its audit trail');

    r = await call('/api/members/not-a-uuid', { cookie });
    assert.equal(r.status, 404, 'bogus id → 404');
    ok('non-uuid member id → 404');

    // audit rows carry actor identity + before/after diffs
    const upd = await sql.query(
      `SELECT actor_label, before, after FROM audit_log WHERE action = 'member.update' LIMIT 1`,
    );
    assert.match(upd.rows[0].actor_label, /treasurer@hiusa\.test/, 'audit records who');
    assert.equal(upd.rows[0].before.fullName, 'Juan Dela Cruz');
    assert.equal(upd.rows[0].after.fullName, 'Juan Dela Cruz Jr.');
    ok('audit rows record actor, before and after');

    // ---------- auditor (read-only) ----------
    const auditorHash = await hash('auditor-pass-1');
    await sql.query(
      `INSERT INTO users (email, password_hash, display_name, username, role)
       VALUES ($1, $2, 'Auditor Test', 'auditor', 'auditor')`,
      ['auditor@hiusa.test', auditorHash],
    );
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'auditor', password: 'auditor-pass-1' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.role, 'auditor');
    const auditorCookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    ok('auditor can sign in');

    r = await call('/api/members', { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read members');
    r = await call('/api/members', {
      method: 'POST',
      cookie: auditorCookie,
      body: { fullName: 'Sneaky Entry' },
    });
    assert.equal(r.status, 403, 'auditor cannot create members');
    r = await call(`/api/members/${mariaId}`, {
      method: 'PATCH',
      cookie: auditorCookie,
      body: { fullName: 'Hacked' },
    });
    assert.equal(r.status, 403, 'auditor cannot edit members');
    ok('auditor is read-only: reads 200, writes 403 (server-enforced)');

    r = await call('/api/audit', { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read audit trail');
    assert.ok(r.json.total >= 5);
    let prev = 0;
    for (const e of r.json.entries) {
      assert.equal(typeof e.createdAt, 'string', 'createdAt is present');
      const t = Date.parse(e.createdAt);
      assert.ok(Number.isFinite(t), 'createdAt parses as a date');
      if (prev) assert.ok(t <= prev, 'audit sorted newest-first');
      prev = t;
    }
    ok(`audit endpoint readable by auditor (${r.json.total} entries, newest first)`);

    r = await call('/api/audit?entityType=member', { cookie });
    assert.ok(r.json.entries.length > 0);
    assert.ok(
      r.json.entries.every(
        (e: { entityType: string; createdAt: string }) =>
          e.entityType === 'member' && typeof e.createdAt === 'string',
      ),
      'entityType filter works and rows are camelCase',
    );
    r = await call('/api/audit?entityId=not-a-uuid', { cookie });
    assert.equal(r.status, 200, 'non-uuid entityId returns 200 empty instead of 500');
    assert.equal(r.json.total, 0);
    r = await call('/api/audit?limit=2.5&offset=1.5', { cookie });
    assert.equal(r.status, 200, 'fractional audit pagination falls back safely');
    assert.ok(Array.isArray(r.json.entries), 'audit rows are returned');
    r = await call('/api/audit?limit=5&offset=999999', { cookie });
    assert.equal(r.status, 200, 'offset past the end returns 200');
    assert.equal(r.json.entries.length, 0);
    assert.ok(r.json.total > 0, 'total still reflects matching audit rows on an empty page');
    ok('audit entityType/entityId filters and pagination edge cases work');

    // ---------- settings seed ----------
    const settings = await sql.query(
      `SELECT interest_rate_pct::float AS interest, penalty_rate_pct::float AS penalty,
              grace_days, max_loan_centavos,
              attendance_required_count, attendance_window_size,
              count_late_as_present, count_excused_as_present,
              membership_fee_centavos, monthly_dues_centavos, monthly_dues_due_day,
              absence_penalty_centavos, new_member_required_meetings
         FROM settings ORDER BY effective_from DESC LIMIT 1`,
    );
    assert.equal(settings.rows.length, 1, 'a settings version exists');
    assert.equal(settings.rows[0].interest, 5);
    assert.equal(settings.rows[0].penalty, 10);
    assert.equal(settings.rows[0].grace_days, 3);
    assert.equal(settings.rows[0].max_loan_centavos, 1000000);
    assert.equal(settings.rows[0].attendance_required_count, 4);
    assert.equal(settings.rows[0].attendance_window_size, 5);
    assert.equal(settings.rows[0].count_late_as_present, false);
    assert.equal(settings.rows[0].count_excused_as_present, false);
    assert.equal(Number(settings.rows[0].membership_fee_centavos), 2500);
    assert.equal(Number(settings.rows[0].monthly_dues_centavos), 2500);
    assert.equal(settings.rows[0].monthly_dues_due_day, 1);
    assert.equal(Number(settings.rows[0].absence_penalty_centavos), 5000);
    assert.equal(settings.rows[0].new_member_required_meetings, 3);
    ok('seeded settings version: 5% / 10% / 3 days / ₱10,000 / 4-of-5 / fees & penalties defaults');

    // ---------- contributions, loans & payments ----------
    // Auditor cannot add funds, issue loans, or record payments.
    r = await call('/api/contributions', {
      method: 'POST',
      cookie: auditorCookie,
      body: { memberId: mariaId, amountPesos: 1000 },
    });
    assert.equal(r.status, 403, 'auditor cannot add funds');
    r = await call('/api/loans', {
      method: 'POST',
      cookie: auditorCookie,
      body: { memberId: mariaId, principalPesos: 1000, termMonths: 5 },
    });
    assert.equal(r.status, 403, 'auditor cannot issue loans');
    ok('auditor blocked from money writes (403)');

    // Fund the revolving fund with ₱12,000 (duplicate key blocked).
    r = await call('/api/contributions', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, amountPesos: 12000, method: 'cash', idempotencyKey: 'con-1' },
    });
    assert.equal(r.status, 201, 'contribution created');
    assert.equal(r.json.contribution.contributionNo, 'CON-0001');
    assert.equal(r.json.availableFundsCentavos, 1200000);

    r = await call('/api/contributions', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, amountPesos: 12000, method: 'cash', idempotencyKey: 'con-1' },
    });
    assert.equal(r.status, 409, 'duplicate contribution blocked');
    r = await call('/api/contributions', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, amountPesos: 100.123, method: 'cash', idempotencyKey: 'con-bad' },
    });
    assert.equal(r.status, 400, 'amount with more than 2 decimals rejected');
    r = await call('/api/contributions?limit=2.5', { cookie });
    assert.equal(r.status, 200, 'fractional contribution limit falls back safely');
    ok('contribution recorded (₱12,000), duplicate and over-precision blocked');

    // ---------- meeting attendance & borrowing eligibility ----------
    const today = manilaToday();
    const meetingDates = [
      addDays(today, -30),
      addDays(today, -23),
      addDays(today, -16),
      addDays(today, -9),
      addDays(today, -2),
    ];

    r = await call('/api/attendance');
    assert.equal(r.status, 401, 'attendance requires sign-in');
    r = await call('/api/attendance', { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read attendance');
    assert.equal(r.json.meetings.length, 0);
    assert.equal(r.json.asOfDate, today);
    assert.deepEqual(r.json.rules, {
      requiredCount: 4,
      windowSize: 5,
      lateCounts: false,
      excusedCounts: false,
    });
    ok('attendance starts empty with default 4-of-5 rules (auditor readable)');

    r = await call('/api/members?status=active', { cookie });
    const mariaBefore = r.json.members.find((m: { id: string }) => m.id === mariaId);
    assert.ok(mariaBefore?.attendance, 'member list includes attendance summary');
    assert.equal(mariaBefore.attendance.eligible, false);
    assert.equal(mariaBefore.attendance.qualifyingCount, 0);
    assert.equal(mariaBefore.attendance.meetingsConsidered, 0);
    r = await call(`/api/members/${mariaId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.attendance.eligible, false);
    assert.deepEqual(r.json.attendanceHistory, []);
    ok('member list/detail show attendance count and eligibility status');

    // Attendance is enforced on the server when issuing a loan.
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        principalPesos: 1000,
        termMonths: 5,
        idempotencyKey: 'loan-ineligible',
      },
    });
    assert.equal(r.status, 400, 'member without attendance cannot borrow');
    assert.match(r.json.error, /New members must attend at least 3 meetings/);
    ok('loan issuance blocked for new member below 3-meeting threshold (400)');

    r = await call('/api/attendance', {
      method: 'POST',
      cookie: auditorCookie,
      body: { meetingDate: meetingDates[0] },
    });
    assert.equal(r.status, 403, 'auditor cannot record meetings');
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: {
        meetingDate: meetingDates[0],
        records: [{ memberId: mariaId, status: 'maybe' }],
      },
    });
    assert.equal(r.status, 400, 'invalid attendance status rejected');
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: {
        meetingDate: meetingDates[0],
        records: [
          { memberId: mariaId, status: 'present' },
          { memberId: mariaId, status: 'absent' },
        ],
      },
    });
    assert.equal(r.status, 400, 'duplicate member record rejected');
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: {
        meetingDate: meetingDates[0],
        records: [{ memberId: '00000000-0000-0000-0000-000000000000', status: 'present' }],
      },
    });
    assert.equal(r.status, 400, 'unknown attendance member rejected');
    ok('meeting creation is treasurer-only and validates records/members');

    // Meeting 1: present with a note.
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: {
        meetingDate: meetingDates[0],
        title: 'General assembly',
        notes: 'Budget review',
        records: [{ memberId: mariaId, status: 'present', note: 'On time' }],
      },
    });
    assert.equal(r.status, 201, 'meeting created');
    assert.equal(r.json.meeting.meetingDate, meetingDates[0]);
    assert.equal(r.json.meeting.title, 'General assembly');
    assert.equal(r.json.meeting.notes, 'Budget review');
    assert.equal(r.json.meeting.presentCount, 1);
    assert.equal(r.json.meeting.records.length, 1);
    assert.equal(r.json.meeting.records[0].memberNo, 'M-0002');
    assert.equal(r.json.meeting.records[0].status, 'present');
    const meeting1Id = r.json.meeting.id;

    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: { meetingDate: meetingDates[0], title: 'Duplicate date' },
    });
    assert.equal(r.status, 409, 'duplicate meeting date blocked');

    // Meetings 2 and 3: present.
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: {
        meetingDate: meetingDates[1],
        records: [{ memberId: mariaId, status: 'present' }],
      },
    });
    assert.equal(r.status, 201);
    const meeting2Id = r.json.meeting.id;
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: {
        meetingDate: meetingDates[2],
        records: [{ memberId: mariaId, status: 'present' }],
      },
    });
    assert.equal(r.status, 201);

    // New members become eligible once they have attended the required 3 meetings.
    r = await call(`/api/members/${mariaId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.attendance.eligible, true, '3 meetings satisfies new-member rule');
    assert.deepEqual(r.json.member.attendance.newMemberRequirement, {
      requiredCount: 3,
      qualifyingCount: 3,
      meetingsConsidered: 3,
      eligible: true,
    });
    ok('new member becomes eligible after attending 3 qualifying meetings');

    // Meeting 4: add a record via PATCH, clear it, then re-add it.
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: { meetingDate: meetingDates[3] },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.meeting.title, 'Monthly meeting');
    assert.equal(r.json.meeting.records.length, 0);
    const meeting4Id = r.json.meeting.id;

    r = await call(`/api/attendance/${meeting4Id}`, {
      method: 'PATCH',
      cookie: auditorCookie,
      body: { records: [{ memberId: mariaId, status: 'present' }] },
    });
    assert.equal(r.status, 403, 'auditor cannot edit meetings');
    r = await call(`/api/attendance/${meeting4Id}`, {
      method: 'PATCH',
      cookie,
      body: { records: [{ memberId: mariaId, status: 'present' }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.changed, true);
    assert.equal(r.json.meeting.presentCount, 1);

    r = await call(`/api/attendance/${meeting4Id}`, {
      method: 'PATCH',
      cookie,
      body: { records: [{ memberId: mariaId, status: null }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.meeting.records.length, 0, 'null status clears an attendance row');
    r = await call(`/api/attendance/${meeting4Id}`, {
      method: 'PATCH',
      cookie,
      body: { records: [{ memberId: mariaId, status: 'present' }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.meeting.presentCount, 1);

    r = await call(`/api/attendance/${meeting2Id}`, {
      method: 'PATCH',
      cookie,
      body: { meetingDate: meetingDates[0] },
    });
    assert.equal(r.status, 409, 'moving a meeting onto an existing date blocked');
    r = await call('/api/attendance/00000000-0000-0000-0000-000000000000', {
      method: 'PATCH',
      cookie,
      body: { title: 'Missing' },
    });
    assert.equal(r.status, 404, 'missing meeting edit returns 404');
    r = await call('/api/attendance/not-a-uuid', { cookie });
    assert.equal(r.status, 404, 'invalid meeting id returns 404');
    ok('meetings/attendance can be created and edited; duplicate dates and bad ids handled');

    // Meeting 5: absent (oldest four are present -> 4 of 5 eligible).
    r = await call('/api/attendance', {
      method: 'POST',
      cookie,
      body: {
        meetingDate: meetingDates[4],
        title: 'Monthly assembly',
        records: [{ memberId: mariaId, status: 'absent', note: 'Away' }],
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.meeting.absentCount, 1);
    const meeting5Id = r.json.meeting.id;

    r = await call('/api/collectibles?limit=200', { cookie });
    assert.equal(r.status, 200);
    const absenceCharge = r.json.collectibles.find(
      (c: { source: string }) => c.source === 'absence_penalty',
    );
    assert.ok(absenceCharge, 'absent meeting auto-charges an absence penalty collectible');
    assert.equal(absenceCharge.collectibleNo, 'COL-0003');
    assert.equal(absenceCharge.category, 'absence_penalty');
    assert.equal(absenceCharge.amountCentavos, 5000);
    assert.equal(absenceCharge.memberName, 'Maria Santos');
    ok('absence auto-charged ₱50 penalty collectible for the absent member');

    r = await call('/api/attendance?limit=10', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.meetings.length, 5, 'five meetings recorded');
    assert.deepEqual(
      r.json.meetings.map((m: { meetingDate: string }) => m.meetingDate),
      [...meetingDates].reverse(),
      'meetings newest-first',
    );
    assert.equal(r.json.meetings[0].notes, null);
    assert.equal(r.json.meetings[4].title, 'General assembly');

    r = await call(`/api/attendance?asOf=${meetingDates[2]}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.meetings.length, 3, 'asOf hides later meetings');
    assert.equal(r.json.meetings[0].meetingDate, meetingDates[2]);

    r = await call(`/api/attendance/${meeting1Id}`, { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read meeting detail');
    assert.equal(r.json.meeting.id, meeting1Id);

    r = await call(`/api/members/${mariaId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.attendance.eligible, true, '4 of last 5 eligible');
    assert.equal(r.json.member.attendance.qualifyingCount, 4);
    assert.equal(r.json.member.attendance.meetingsConsidered, 5);
    assert.equal(r.json.member.attendance.presentCount, 4);
    assert.equal(r.json.member.attendance.absentCount, 1);
    assert.deepEqual(
      r.json.attendanceHistory.map((h: { status: string | null }) => h.status),
      ['absent', 'present', 'present', 'present', 'present'],
      'member attendance history newest-first',
    );
    assert.equal(r.json.attendanceHistory[4].title, 'General assembly');

    r = await call('/api/members?status=active', { cookie });
    const mariaAfter = r.json.members.find((m: { id: string }) => m.id === mariaId);
    assert.equal(mariaAfter.attendance.eligible, true);
    assert.equal(mariaAfter.attendance.qualifyingCount, 4);
    r = await call('/api/members?status=inactive', { cookie });
    const juan = r.json.members.find((m: { id: string }) => m.id === juanId);
    assert.equal(juan.attendance.eligible, false);
    assert.equal(juan.attendance.qualifyingCount, 0);
    assert.equal(juan.attendance.meetingsConsidered, 5);
    assert.equal(juan.attendance.absentCount, 5, 'missing attendance counts as absent');
    ok('4-of-5 attendance makes Maria eligible; missing records count against Juan');

    r = await call('/api/audit?entityType=meeting&limit=50', { cookie });
    assert.equal(r.status, 200);
    assert.ok(r.json.entries.length > 0, 'meeting changes are audited');
    assert.ok(
      r.json.entries.every((e: { entityType: string }) => e.entityType === 'meeting'),
      'meeting audit filter is exact',
    );
    const meetingActions = r.json.entries.map((e: { action: string }) => e.action);
    assert.ok(meetingActions.includes('meeting.create'));
    assert.ok(meetingActions.includes('meeting.update'));
    ok('meeting create/update actions appear in the audit trail');

    // Block loan above max (₱10,000).
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, principalPesos: 11000, termMonths: 5, idempotencyKey: 'loan-overmax' },
    });
    assert.equal(r.status, 400, 'loan above max blocked');
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, principalPesos: 1000, termMonths: true, idempotencyKey: 'loan-badterm' },
    });
    assert.equal(r.status, 400, 'boolean termMonths rejected');
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, principalPesos: 1000, termMonths: 1.5, idempotencyKey: 'loan-fracterm' },
    });
    assert.equal(r.status, 400, 'fractional termMonths rejected');
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, principalPesos: 1000, termMonths: 3, idempotencyKey: 'loan-nonstep' },
    });
    assert.equal(r.status, 400, 'non-multiple-of-5 termMonths rejected');
    ok('loan above max limit and invalid terms blocked (400)');

    // Issue loan of ₱8,000 (5% flat = ₱400 interest, total ₱8,400, 5 months).
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        principalPesos: 8000,
        termMonths: 5,
        issuedOn: today,
        purpose: 'Sari-sari store',
        exceptionReason: 'Smoke exception: standard test loan',
        idempotencyKey: 'loan-1',
      },
    });
    assert.equal(r.status, 201, 'loan created');
    const loanId = r.json.loan.id;
    assert.equal(r.json.loan.loanNo, 'L-0001');
    assert.equal(r.json.loan.interestRatePct, 5);
    assert.equal(r.json.loan.interestCentavos, 40000);
    assert.equal(r.json.loan.isOverdue, false, 'freshly issued loan is not overdue');
    assert.equal(r.json.loan.outstandingPenaltyCentavos, 0);
    assert.equal(r.json.availableFundsCentavos, 400000);

    // Duplicate loan submission blocked.
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        principalPesos: 8000,
        termMonths: 5,
        issuedOn: today,
        idempotencyKey: 'loan-1',
      },
    });
    assert.equal(r.status, 409, 'duplicate loan blocked');
    ok('loan issued (L-0001, interest snapshot, schedule) and duplicate blocked (409)');

    // Block loan above available funds (₱4,000 left).
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, principalPesos: 5000, termMonths: 5, idempotencyKey: 'loan-nofunds' },
    });
    assert.equal(r.status, 400, 'loan above available funds blocked');
    ok('loan above available funds blocked (400)');

    // Partial payment of ₱1,000 (receipt RCP-0001).
    r = await call('/api/payments', {
      method: 'POST',
      cookie,
      body: { loanId, amountPesos: 1000, method: 'cash', idempotencyKey: 'pay-1' },
    });
    assert.equal(r.status, 201, 'partial payment created');
    const payId = r.json.receipt.id;
    assert.equal(r.json.receipt.paymentNo, 'RCP-0001');
    assert.equal(r.json.receipt.loanRemainingBalanceAfterCentavos, 740000);
    assert.equal(r.json.receipt.loanStatus, 'active');

    // Duplicate payment submission blocked.
    r = await call('/api/payments', {
      method: 'POST',
      cookie,
      body: { loanId, amountPesos: 1000, method: 'cash', idempotencyKey: 'pay-1' },
    });
    assert.equal(r.status, 409, 'duplicate payment blocked');
    ok('partial payment recorded (RCP-0001) and duplicate blocked (409)');

    // Overpayment blocked (remaining is ₱7,400).
    r = await call('/api/payments', {
      method: 'POST',
      cookie,
      body: { loanId, amountPesos: 7400.01, method: 'gcash', idempotencyKey: 'pay-over' },
    });
    assert.equal(r.status, 400, 'overpayment blocked');
    ok('overpayment blocked (400)');

    // Printable receipt endpoint returns accurate snapshot.
    r = await call(`/api/payments/${payId}`, { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read receipt');
    assert.equal(r.json.receipt.paymentNo, 'RCP-0001');
    assert.equal(r.json.receipt.loanRemainingBalanceAfterCentavos, 740000);
    ok('receipt endpoint readable by auditor with accurate balance');

    // Pay off remaining ₱7,400 → loan becomes fully_paid.
    r = await call('/api/payments', {
      method: 'POST',
      cookie,
      body: { loanId, amountPesos: 7400, method: 'gcash', reference: 'GC-999', idempotencyKey: 'pay-2' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.receipt.paymentNo, 'RCP-0002');
    assert.equal(r.json.receipt.loanStatus, 'fully_paid');
    assert.equal(r.json.receipt.loanRemainingBalanceAfterCentavos, 0);
    ok('full payoff marks loan fully_paid with unique receipt RCP-0002');

    // Fully paid before the due date -> automatic 50% interest cash patronage.
    r = await call('/api/patronage?limit=200', { cookie });
    assert.equal(r.status, 200);
    const autoPatronage = r.json.distributions.find(
      (d: { loanId: string | null }) => d.loanId === loanId,
    );
    assert.ok(autoPatronage, 'fully paid loan auto-creates a patronage payout');
    assert.equal(autoPatronage.source, 'loan_completion');
    assert.equal(autoPatronage.amountCentavos, 20000, '50% of ₱400 interest = ₱200');
    assert.equal(autoPatronage.patronageRatePct, 50);
    assert.equal(autoPatronage.interestBaseCentavos, 40000);
    assert.equal(autoPatronage.onTime, true);
    assert.equal(autoPatronage.method, 'cash');
    r = await call(`/api/loans/${loanId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.patronage.distributionNo, autoPatronage.distributionNo);
    ok('full payoff auto-records cash patronage refund (50% before due date)');

    // Double-entry journal stays balanced across all entries.
    const unbalanced = await sql.query(
      `SELECT journal_entry_id FROM journal_lines
        GROUP BY journal_entry_id
       HAVING SUM(debit_centavos) <> SUM(credit_centavos)`,
    );
    assert.equal(unbalanced.rows.length, 0, 'every journal entry is balanced');
    ok('all double-entry journal entries are balanced');

    // Concurrent duplicate submissions with the same idempotency key: one wins, one is a 409.
    const race = await Promise.all([
      call('/api/contributions', {
        method: 'POST',
        cookie,
        body: { memberId: mariaId, amountPesos: 50, method: 'cash', idempotencyKey: 'con-race' },
      }),
      call('/api/contributions', {
        method: 'POST',
        cookie,
        body: { memberId: mariaId, amountPesos: 50, method: 'cash', idempotencyKey: 'con-race' },
      }),
    ]);
    const raceStatuses = race.map((x) => x.status).sort((a, b) => a - b);
    assert.deepEqual(raceStatuses, [201, 409], 'concurrent duplicate gets 201 + 409, never 500');
    ok('concurrent duplicate contribution is handled as 409, not 500');

    // Reports/summary must reconcile with the cashbook journal.
    const cashRow = await sql.query(
      `SELECT COALESCE(SUM(debit_centavos - credit_centavos), 0)::bigint AS cash
         FROM journal_lines WHERE account = 'CASH_ON_HAND'`,
    );
    const cashCentavos = Number(cashRow.rows[0].cash);
    const summary = await call('/api/loans', { cookie });
    assert.equal(summary.status, 200);
    assert.equal(
      summary.json.summary.availableFundsCentavos,
      cashCentavos,
      'available funds summary equals CASH_ON_HAND journal total',
    );
    const loanRow = await sql.query(
      `SELECT l.outstanding_principal_centavos + l.outstanding_interest_centavos +
              l.outstanding_penalty_centavos AS outstanding,
              l.status
         FROM loans l WHERE l.id = $1`,
      [loanId],
    );
    assert.equal(loanRow.rows[0].status, 'fully_paid');
    assert.equal(Number(loanRow.rows[0].outstanding), 0, 'paid-off loan has zero stored outstanding');
    assert.equal(summary.json.summary.totalOutstandingCentavos, 0, 'summary shows zero outstanding');
    assert.equal(summary.json.summary.activeCount, 0, 'summary shows no active loans');
    assert.equal(cashCentavos, 1225000, 'cashbook reflects contributions, disbursement, payments, patronage');
    ok('loan summary/cashbook figures reconcile after contribution, disbursement and payoff');

    // ---------- editable attendance policy in settings ----------
    r = await call(`/api/attendance/${meeting4Id}`, {
      method: 'PATCH',
      cookie,
      body: { records: [{ memberId: mariaId, status: 'late' }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.meeting.lateCount, 1);
    assert.equal(r.json.meeting.presentCount, 0);

    r = await call(`/api/attendance/${meeting5Id}`, {
      method: 'PATCH',
      cookie,
      body: { records: [{ memberId: mariaId, status: 'excused' }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.meeting.excusedCount, 1);
    assert.equal(r.json.meeting.absentCount, 0);

    r = await call('/api/collectibles?limit=200', { cookie });
    assert.equal(r.status, 200);
    assert.equal(
      r.json.collectibles.filter((c: { source: string }) => c.source === 'absence_penalty').length,
      0,
      'correcting an absence voids the unpaid penalty collectible',
    );
    const absenceVoid = await sql.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE action = 'collectible.void'`,
    );
    assert.equal(absenceVoid.rows[0].n, 1, 'absence penalty void is audited');
    ok('correcting absent attendance to excused voids the absence penalty collectible');

    r = await call(`/api/members/${mariaId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.attendance.presentCount, 3);
    assert.equal(r.json.member.attendance.lateCount, 1);
    assert.equal(r.json.member.attendance.excusedCount, 1);
    assert.equal(r.json.member.attendance.qualifyingCount, 3);
    assert.equal(r.json.member.attendance.eligible, false);
    assert.equal(r.json.member.attendance.lateCounts, false);
    assert.equal(r.json.member.attendance.excusedCounts, false);
    ok('late/excused attendance does not count toward borrowing by default');

    r = await call('/api/settings');
    assert.equal(r.status, 401, 'settings require sign-in');
    r = await call('/api/settings', { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read settings');
    assert.equal(r.json.settings.attendanceRequiredCount, 4);
    assert.equal(r.json.settings.attendanceWindowSize, 5);
    assert.equal(r.json.settings.countLateAsPresent, false);
    assert.equal(r.json.settings.countExcusedAsPresent, false);
    assert.equal(r.json.settings.penaltyRatePct, 10);
    assert.equal(r.json.settings.membershipFeeCentavos, 2500);
    assert.equal(r.json.settings.monthlyDuesCentavos, 2500);
    assert.equal(r.json.settings.monthlyDuesDueDay, 1);
    assert.equal(r.json.settings.absencePenaltyCentavos, 5000);
    assert.equal(r.json.settings.newMemberRequiredMeetings, 3);
    assert.equal(r.json.history.length, 1);
    assert.equal(r.json.asOfDate, today);

    const baseSettings = {
      effectiveFrom: today,
      interestRatePct: 5,
      penaltyRatePct: 10,
      graceDays: 3,
      maxLoanPesos: 10000,
      attendanceRequiredCount: 4,
      attendanceWindowSize: 5,
      countLateAsPresent: false,
      countExcusedAsPresent: false,
      membershipFeePesos: 25,
      monthlyDuesPesos: 25,
      monthlyDuesDueDay: 1,
      absencePenaltyPesos: 50,
      newMemberRequiredMeetings: 3,
      note: 'Attendance policy check',
    };
    r = await call('/api/settings', {
      method: 'POST',
      cookie: auditorCookie,
      body: baseSettings,
    });
    assert.equal(r.status, 403, 'auditor cannot change settings');

    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, attendanceRequiredCount: 5, attendanceWindowSize: 4 },
    });
    assert.equal(r.status, 400, 'required count above window rejected');
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, attendanceWindowSize: 25 },
    });
    assert.equal(r.status, 400, 'attendance window above 24 rejected');
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, countLateAsPresent: 'yes' },
    });
    assert.equal(r.status, 400, 'non-boolean attendance toggle rejected');
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, interestRatePct: 5.1234 },
    });
    assert.equal(r.status, 400, 'over-precision interest rate rejected');
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, maxLoanPesos: 0 },
    });
    assert.equal(r.status, 400, 'non-positive max loan rejected');
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, monthlyDuesDueDay: 29 },
    });
    assert.equal(r.status, 400, 'monthly dues due day above 28 rejected');
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, newMemberRequiredMeetings: 25 },
    });
    assert.equal(r.status, 400, 'new member meetings above 24 rejected');
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, absencePenaltyPesos: -1 },
    });
    assert.equal(r.status, 400, 'negative absence penalty rejected');
    ok('settings API validates attendance policy, roles, and financial fields');

    // Version 1: late now counts.
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: { ...baseSettings, countLateAsPresent: true, note: 'Late counts toward attendance' },
    });
    assert.equal(r.status, 201, 'settings version created');
    assert.equal(r.json.settings.interestRatePct, 5);
    assert.equal(r.json.settings.penaltyRatePct, 10);
    assert.equal(r.json.settings.graceDays, 3);
    assert.equal(r.json.settings.maxLoanCentavos, 1000000);
    assert.equal(r.json.settings.attendanceRequiredCount, 4);
    assert.equal(r.json.settings.attendanceWindowSize, 5);
    assert.equal(r.json.settings.countLateAsPresent, true);
    assert.equal(r.json.settings.countExcusedAsPresent, false);
    assert.equal(r.json.settings.membershipFeeCentavos, 2500);
    assert.equal(r.json.settings.monthlyDuesCentavos, 2500);
    assert.equal(r.json.settings.monthlyDuesDueDay, 1);
    assert.equal(r.json.settings.absencePenaltyCentavos, 5000);
    assert.equal(r.json.settings.newMemberRequiredMeetings, 3);
    assert.equal(r.json.settings.note, 'Late counts toward attendance');

    r = await call(`/api/members/${mariaId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.attendance.qualifyingCount, 4, 'late now counts');
    assert.equal(r.json.member.attendance.eligible, true);
    assert.equal(r.json.member.attendance.lateCounts, true);
    assert.equal(r.json.member.attendance.excusedCounts, false);
    r = await call('/api/attendance', { cookie });
    assert.deepEqual(r.json.rules, {
      requiredCount: 4,
      windowSize: 5,
      lateCounts: true,
      excusedCounts: false,
    });

    // Version 2: excused counts, late does not (append on the same effective date).
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: {
        ...baseSettings,
        countLateAsPresent: false,
        countExcusedAsPresent: true,
        note: 'Excused counts toward attendance',
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.settings.effectiveFrom, today, 'same-day settings version appended');
    r = await call(`/api/members/${mariaId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.member.attendance.qualifyingCount, 4, 'excused now counts');
    assert.equal(r.json.member.attendance.eligible, true);
    assert.equal(r.json.member.attendance.lateCounts, false);
    assert.equal(r.json.member.attendance.excusedCounts, true);

    // Version 3: 2 of the last 4 meetings; neither late nor excused counts.
    r = await call('/api/settings', {
      method: 'POST',
      cookie,
      body: {
        ...baseSettings,
        attendanceRequiredCount: 2,
        attendanceWindowSize: 4,
        note: '2 of last 4; late and excused not counted',
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.settings.attendanceRequiredCount, 2);
    assert.equal(r.json.settings.attendanceWindowSize, 4);

    r = await call(`/api/members/${mariaId}`, { cookie });
    assert.equal(r.status, 200);
    const adjusted = r.json.member.attendance;
    assert.equal(adjusted.windowSize, 4, 'custom meeting window applied');
    assert.equal(adjusted.requiredCount, 2);
    assert.equal(adjusted.meetingsConsidered, 4);
    assert.equal(adjusted.presentCount, 2);
    assert.equal(adjusted.lateCount, 1);
    assert.equal(adjusted.excusedCount, 1);
    assert.equal(adjusted.qualifyingCount, 2);
    assert.equal(adjusted.eligible, true);
    ok('settings toggles for late/excused and adjusted threshold/window change eligibility');

    r = await call('/api/settings', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.history.length, 4, 'settings versions are append-only');
    assert.equal(r.json.settings.attendanceRequiredCount, 2);
    assert.equal(r.json.settings.attendanceWindowSize, 4);
    assert.equal(r.json.settings.countLateAsPresent, false);
    assert.equal(r.json.settings.countExcusedAsPresent, false);
    assert.equal(r.json.settings.note, '2 of last 4; late and excused not counted');
    assert.equal(r.json.history[0].attendanceWindowSize, 4);
    assert.equal(r.json.history[1].countExcusedAsPresent, true);
    assert.equal(r.json.history[2].countLateAsPresent, true);
    assert.equal(r.json.history[3].note, 'Initial settings');

    r = await call('/api/audit?entityType=settings&limit=50', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.entries.length, 3, 'three settings changes audited');
    assert.ok(
      r.json.entries.every(
        (e: { action: string; entityType: string }) =>
          e.entityType === 'settings' && e.action === 'settings.create',
      ),
      'settings audit rows are recorded',
    );
    ok('settings history and audit trail preserve every attendance policy version');

    // ---------- financial reports ----------
    r = await call('/api/reports');
    assert.equal(r.status, 401, 'reports require sign-in');
    r = await call(`/api/reports/member?memberId=${mariaId}`);
    assert.equal(r.status, 401, 'member statement requires sign-in');
    r = await call('/api/reports/export?type=fund');
    assert.equal(r.status, 401, 'report export requires sign-in');
    ok('reports, member statements and CSV exports require sign-in (401)');

    r = await call('/api/reports?from=2026-13-01', { cookie });
    assert.equal(r.status, 400, 'invalid report date rejected');
    r = await call(`/api/reports?from=${addDays(today, 1)}&to=${today}`, { cookie });
    assert.equal(r.status, 400, 'from date after to date rejected');
    r = await call('/api/reports', { method: 'POST', cookie, body: {} });
    assert.equal(r.status, 405, 'reports are read-only');
    r = await call('/api/reports/member?memberId=not-a-uuid', { cookie });
    assert.equal(r.status, 400, 'invalid member id rejected');
    r = await call('/api/reports/member?memberId=00000000-0000-4000-8000-000000000000', {
      cookie,
    });
    assert.equal(r.status, 404, 'unknown member statement is 404');
    r = await call('/api/reports/export?type=nope', { cookie });
    assert.equal(r.status, 400, 'unknown export type rejected');
    r = await call(
      '/api/reports/export?type=member&memberId=00000000-0000-4000-8000-000000000000',
      { cookie },
    );
    assert.equal(r.status, 404, 'unknown member export is 404');
    ok('report endpoints validate dates, member ids, methods and export types');

    // Issue two backdated loans so the aging report has overdue buckets:
    // Loan A (₱1,000 / 15 months = 3 payments every 5 months, issued ~15.5
    // months ago) → 3 overdue installments (two in 90+ and one in 1–30);
    // Loan B (₱500 / 5 months = 1 payment, issued ~20 months ago) → 90+ bucket
    // and the oldest overdue loan.
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        principalPesos: 1000,
        termMonths: 15,
        issuedOn: addDays(today, -470),
        purpose: 'Report aging A',
        exceptionReason: 'Smoke exception: report aging scenario',
        idempotencyKey: 'loan-report-a',
      },
    });
    assert.equal(r.status, 201, 'backdated loan A issued');
    assert.equal(r.json.loan.loanNo, 'L-0002');
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        principalPesos: 500,
        termMonths: 5,
        issuedOn: addDays(today, -600),
        purpose: 'Report aging B',
        exceptionReason: 'Smoke exception: report aging scenario',
        idempotencyKey: 'loan-report-b',
      },
    });
    assert.equal(r.status, 201, 'backdated loan B issued');
    assert.equal(r.json.loan.loanNo, 'L-0003');
    const loanBId = r.json.loan.id;
    ok('two backdated loans issued for aging scenarios (L-0002, L-0003)');

    // Expected assessed penalties/balances for the two overdue loans, using the
    // shared pure finance helpers (10% per month, 3 grace days).
    const schedRows = await sql.query<{
      loan_no: string;
      installment_no: number;
      due_on: string;
      principal_centavos: string;
      interest_centavos: string;
      penalty_centavos: string;
      paid_principal_centavos: string;
      paid_interest_centavos: string;
      paid_penalty_centavos: string;
    }>(
      `SELECT l.loan_no, ls.installment_no, ls.due_on,
              ls.principal_centavos, ls.interest_centavos, ls.penalty_centavos,
              ls.paid_principal_centavos, ls.paid_interest_centavos, ls.paid_penalty_centavos
         FROM loan_schedule ls
         JOIN loans l ON l.id = ls.loan_id
        WHERE l.loan_no IN ('L-0002', 'L-0003')
        ORDER BY l.loan_no, ls.installment_no`,
    );
    const expectedSchedules = new Map<string, InstallmentState[]>();
    for (const s of schedRows.rows) {
      const list = expectedSchedules.get(s.loan_no) ?? [];
      list.push({
        installmentNo: s.installment_no,
        dueOn: s.due_on,
        principalCentavos: Number(s.principal_centavos),
        interestCentavos: Number(s.interest_centavos),
        penaltyCentavos: Number(s.penalty_centavos),
        paidPrincipalCentavos: Number(s.paid_principal_centavos),
        paidInterestCentavos: Number(s.paid_interest_centavos),
        paidPenaltyCentavos: Number(s.paid_penalty_centavos),
      });
      expectedSchedules.set(s.loan_no, list);
    }
    const expectedAssessed = new Map<string, InstallmentState[]>();
    const expectedBalances = new Map<string, ReturnType<typeof computeLoanBalances>>();
    const expectedBuckets = new Map<string, ReturnType<typeof computeAgingBuckets>>();
    for (const loanNo of ['L-0002', 'L-0003']) {
      const assessed = assessSchedulePenalties(
        expectedSchedules.get(loanNo) ?? [],
        today,
        3,
        10,
      );
      expectedAssessed.set(loanNo, assessed);
      expectedBalances.set(loanNo, computeLoanBalances(assessed, today, 3));
      expectedBuckets.set(loanNo, computeAgingBuckets(assessed, today, 3));
    }
    const balA = expectedBalances.get('L-0002')!;
    const balB = expectedBalances.get('L-0003')!;
    const bucketsA = expectedBuckets.get('L-0002')!;
    const bucketsB = expectedBuckets.get('L-0003')!;
    const expectedTotalPenalty =
      balA.outstandingPenaltyCentavos + balB.outstandingPenaltyCentavos;
    const expectedTotalOutstanding = balA.totalOutstandingCentavos + balB.totalOutstandingCentavos;
    const expectedAgingTotals = {
      currentCentavos: bucketsA.currentCentavos + bucketsB.currentCentavos,
      days1to30Centavos: bucketsA.days1to30Centavos + bucketsB.days1to30Centavos,
      days31to60Centavos: bucketsA.days31to60Centavos + bucketsB.days31to60Centavos,
      days61to90Centavos: bucketsA.days61to90Centavos + bucketsB.days61to90Centavos,
      days90plusCentavos: bucketsA.days90plusCentavos + bucketsB.days90plusCentavos,
      totalCentavos: bucketsA.totalCentavos + bucketsB.totalCentavos,
    };
    const pesos2 = (centavos: number) => (centavos / 100).toFixed(2);
    assert.ok(expectedTotalPenalty > 0, 'overdue loans accrue penalty at 10%/month');
    assert.equal(expectedTotalOutstanding, 157500 + expectedTotalPenalty);

    const reportFrom = addDays(today, -30);
    r = await call(`/api/reports?from=${reportFrom}&to=${today}`, { cookie });
    assert.equal(r.status, 200, 'treasurer can read reports');
    const report = r.json;
    assert.equal(report.asOfDate, today);
    assert.deepEqual(report.period, { from: reportFrom, to: today });

    // Paper-aligned financial statements from the journal reconcile to the centavo.
    const st30 = report.statements;
    assert.equal(st30.asOfDate, today);
    assert.deepEqual(st30.period, { from: reportFrom, to: today });
    assert.equal(st30.income.lines.length, 9, 'every income account is shown in paper order');
    assert.equal(
      st30.income.lines.find((l: { account: string }) => l.account === 'MONTHLY_DUES_INCOME')
        .amountCentavos,
      1205000,
    );
    assert.equal(
      st30.income.lines.find((l: { account: string }) => l.account === 'INTEREST_INCOME')
        .amountCentavos,
      40000,
    );
    assert.equal(
      st30.income.lines.find((l: { account: string }) => l.account === 'MEMBERSHIP_FEE_INCOME')
        .amountCentavos,
      5000,
    );
    assert.equal(st30.income.lines[0].account, 'DONATIONS_INCOME');
    assert.equal(st30.income.totalIncomeCentavos, 1250000);
    assert.equal(st30.expenses.totalCentavos, 0);
    assert.deepEqual(st30.expenses.byCategory, []);
    assert.equal(st30.patronageDistributedCentavos, 20000, 'auto patronage from L-0001 payoff');
    assert.equal(st30.surplusBeforePatronageCentavos, 1250000);
    assert.equal(st30.netResultAfterDistributionCentavos, 1230000);
    assert.equal(st30.totalExpensesAndDistributionCentavos, 20000);

    // Statement of financial position as of today.
    assert.equal(st30.position.cashOnHandCentavos, 1075000);
    assert.equal(st30.position.loansReceivableCentavos, 150000);
    assert.equal(st30.position.otherCollectiblesCentavos, 5000);
    assert.equal(st30.position.collectiblesAndReceivablesCentavos, 155000);
    assert.equal(st30.position.totalAssetsCentavos, 1230000);
    assert.equal(st30.position.beginningCapitalCentavos, 0);
    assert.equal(st30.position.capitalAdditionsCentavos, 0);
    assert.equal(st30.position.netResultCentavos, 1230000);
    assert.equal(st30.position.endingFundBalanceCentavos, 1230000);
    assert.equal(st30.position.balanced, true, 'books balance');

    // Trial balance: assets first, then income, debits = credits.
    assert.deepEqual(
      st30.trialBalance.rows.map(
        (row: { account: string; debitCentavos: number; creditCentavos: number }) => [
          row.account,
          row.debitCentavos,
          row.creditCentavos,
        ],
      ),
      [
        ['CASH_ON_HAND', 1075000, 0],
        ['LOANS_RECEIVABLE', 150000, 0],
        ['COLLECTIBLES', 5000, 0],
        ['PATRONAGE_DISTRIBUTED', 20000, 0],
        ['MONTHLY_DUES_INCOME', 0, 1205000],
        ['INTEREST_INCOME', 0, 40000],
        ['MEMBERSHIP_FEE_INCOME', 0, 5000],
      ],
    );
    assert.equal(st30.trialBalance.totalDebitCentavos, 1250000);
    assert.equal(st30.trialBalance.totalCreditCentavos, 1250000);
    assert.equal(st30.trialBalance.balanced, true);

    // Portfolio + aging buckets for the two overdue loans (including assessed penalties).
    assert.equal(report.portfolio.activeLoanCount, 2);
    assert.equal(report.portfolio.fullyPaidLoanCount, 1);
    assert.equal(report.portfolio.outstandingPrincipalCentavos, 150000);
    assert.equal(report.portfolio.outstandingInterestCentavos, 7500);
    assert.equal(report.portfolio.outstandingPenaltyCentavos, expectedTotalPenalty);
    assert.equal(report.portfolio.totalOutstandingCentavos, expectedTotalOutstanding);
    assert.equal(report.portfolio.overdueLoanCount, 2);
    assert.equal(report.portfolio.overdueMemberCount, 1);
    assert.deepEqual(report.agingTotals, expectedAgingTotals);
    assert.equal(report.agingByMember.length, 1);
    assert.equal(report.agingByMember[0].memberNo, 'M-0002');
    assert.equal(report.agingByMember[0].activeLoanCount, 2);
    assert.equal(report.agingByMember[0].overdueLoanCount, 2);
    assert.ok(report.agingByMember[0].oldestOverdueDays > 150, 'oldest overdue > 150 days');
    assert.equal(report.overdueLoans.length, 2);
    assert.equal(report.overdueLoans[0].loanNo, 'L-0003', 'oldest overdue listed first');
    assert.equal(report.overdueLoans[1].loanNo, 'L-0002');
    assert.equal(report.overdueLoans[0].overdueInstallments, 1);
    assert.equal(report.overdueLoans[1].overdueInstallments, 3);
    assert.equal(report.overdueLoans[1].outstandingTotalCentavos, balA.totalOutstandingCentavos);
    ok('financial statements, financial position, trial balance, aging buckets and overdue list reconcile');

    r = await call(`/api/reports?from=2000-01-01&to=${today}`, { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read reports');
    assert.equal(r.json.statements.income.totalIncomeCentavos, 1250000, 'all-time income');
    assert.equal(r.json.statements.expenses.totalCentavos, 0, 'all-time expenses');
    assert.equal(r.json.statements.position.beginningCapitalCentavos, 0, 'no opening yet');
    assert.equal(
      r.json.statements.position.endingFundBalanceCentavos,
      r.json.statements.position.totalAssetsCentavos,
      'all-time ending fund equals total assets',
    );
    assert.equal(r.json.statements.position.balanced, true);
    assert.equal(r.json.statements.trialBalance.totalDebitCentavos, 1250000);
    assert.equal(r.json.statements.trialBalance.balanced, true);
    ok('auditor reads reports; all-time statements stay balanced and reconcile');

    r = await call(`/api/reports/member?memberId=${mariaId}`, { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read member statement');
    const statement = r.json.statement;
    assert.equal(statement.member.memberNo, 'M-0002');
    assert.equal(statement.member.fullName, 'Maria Santos');
    assert.equal(statement.totals.contributedCentavos, 1205000);
    assert.equal(statement.totals.loansReceivedCentavos, 950000);
    assert.equal(statement.totals.totalRepaidCentavos, 840000);
    assert.equal(statement.totals.principalRepaidCentavos, 800000);
    assert.equal(statement.totals.interestPaidCentavos, 40000);
    assert.equal(statement.totals.penaltyPaidCentavos, 0);
    assert.equal(statement.totals.outstandingPrincipalCentavos, 150000);
    assert.equal(statement.totals.outstandingInterestCentavos, 7500);
    assert.equal(statement.totals.outstandingPenaltyCentavos, expectedTotalPenalty);
    assert.equal(statement.totals.totalOutstandingCentavos, expectedTotalOutstanding);
    assert.equal(statement.contributions.length, 2);
    assert.equal(statement.contributions[0].category, 'monthly_dues');
    assert.equal(statement.contributions[0].memberName, 'Maria Santos');
    assert.equal(statement.loans.length, 3);
    assert.equal(
      statement.loans.find((l: { loanNo: string }) => l.loanNo === 'L-0001').status,
      'fully_paid',
    );
    assert.equal(statement.payments.length, 2);
    ok('member statement totals and history are accurate');

    // CSV exports: real download headers + content.
    r = await call(`/api/reports/export?type=fund&from=${reportFrom}&to=${today}`, { cookie });
    assert.equal(r.status, 200, 'financial statements CSV export works');
    assert.ok((r.headers.get('content-type') ?? '').includes('text/csv'), 'CSV content type');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const fundCd = r.headers.get('content-disposition') ?? '';
    assert.ok(fundCd.startsWith('attachment;'), 'attachment disposition');
    assert.ok(
      fundCd.includes(`hiusa-financial-statements-${today}.csv`),
      'financial statements CSV filename',
    );
    assert.ok(r.text.includes('Hiusa Fund - Financial Statements'));
    assert.ok(r.text.includes('Beginning Capital') && r.text.includes('0.00'));
    assert.ok(r.text.includes('Statement of Income') && r.text.includes('Monthly Dues'));
    assert.ok(r.text.includes('Membership Fee') && r.text.includes('50.00'));
    assert.ok(r.text.includes('TOTAL INCOME') && r.text.includes('12500.00'));
    assert.ok(r.text.includes('Cash on Hand') && r.text.includes('10750.00'));
    assert.ok(r.text.includes('TOTAL ASSETS') && r.text.includes('12300.00'));
    assert.ok(r.text.includes('ENDING FUND BALANCE') && r.text.includes('12300.00'));
    assert.ok(r.text.includes('Books balanced') && r.text.includes('YES'));
    assert.ok(r.text.includes('Trial Balance') && r.text.includes('Debit = Credit'));
    ok('financial statements CSV downloads with paper-style statements and trial balance');

    r = await call(`/api/reports/export?type=aging&from=${reportFrom}&to=${today}`, {
      cookie: auditorCookie,
    });
    assert.equal(r.status, 200, 'aging CSV export works');
    assert.ok(
      (r.headers.get('content-disposition') ?? '').includes(`hiusa-loan-aging-${today}.csv`),
    );
    assert.ok(r.text.includes('M-0002') && r.text.includes('Maria Santos'));
    assert.ok(r.text.includes(pesos2(expectedAgingTotals.days1to30Centavos)));
    assert.ok(r.text.includes(pesos2(expectedAgingTotals.days31to60Centavos)));
    assert.ok(r.text.includes(pesos2(expectedAgingTotals.days90plusCentavos)));
    assert.ok(r.text.includes(pesos2(expectedAgingTotals.totalCentavos)));
    assert.ok(r.text.includes('TOTAL'));

    r = await call(`/api/reports/export?type=overdue&from=${reportFrom}&to=${today}`, { cookie });
    assert.equal(r.status, 200, 'overdue CSV export works');
    assert.ok(
      (r.headers.get('content-disposition') ?? '').includes(`hiusa-overdue-loans-${today}.csv`),
    );
    assert.ok(r.text.includes('L-0002') && r.text.includes('L-0003'));
    assert.ok(r.text.includes(pesos2(balA.totalOutstandingCentavos)));
    assert.ok(r.text.includes(pesos2(balA.outstandingPenaltyCentavos)));

    r = await call(`/api/reports/export?type=member&memberId=${mariaId}`, {
      cookie: auditorCookie,
    });
    assert.equal(r.status, 200, 'member statement CSV export works');
    assert.ok(
      (r.headers.get('content-disposition') ?? '').includes(
        `hiusa-member-statement-M-0002-${today}.csv`,
      ),
    );
    assert.ok(r.text.includes('Hiusa Fund - Member Statement'));
    assert.ok(r.text.includes('CON-0001') && r.text.includes('RCP-0001'));
    assert.ok(r.text.includes('L-0003') && r.text.includes(pesos2(expectedTotalOutstanding)));
    ok('aging, overdue-loans and member-statement CSV exports contain the right data');

    // ---------- finance modules: expenses, patronage, collectibles, opening ----------
    // Auth: new endpoints require sign-in; auditor is read-only.
    for (const path of ['/api/expenses', '/api/patronage', '/api/collectibles', '/api/fund/opening']) {
      r = await call(path);
      assert.equal(r.status, 401, `${path} requires sign-in`);
    }
    for (const [path, body] of [
      ['/api/expenses', { category: 'Utilities', description: 'x', amountPesos: 10 }],
      ['/api/patronage', { memberId: mariaId, amountPesos: 10 }],
      [
        '/api/collectibles',
        { memberId: mariaId, category: 'monthly_dues', description: 'x', amountPesos: 10 },
      ],
      [
        '/api/collectibles/pay',
        { collectibleId: '00000000-0000-4000-8000-000000000000', amountPesos: 10 },
      ],
      ['/api/fund/opening', { cashPesos: 100 }],
    ] as Array<[string, Record<string, unknown>]>) {
      r = await call(path, { method: 'POST', cookie: auditorCookie, body });
      assert.equal(r.status, 403, `auditor cannot POST ${path}`);
    }
    for (const path of ['/api/expenses', '/api/patronage', '/api/collectibles']) {
      r = await call(path, { cookie: auditorCookie });
      assert.equal(r.status, 200, `auditor can read ${path}`);
    }
    r = await call('/api/fund/opening', { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor can read opening balance');
    assert.equal(r.json.opening, null, 'opening balance starts empty');
    ok('finance module endpoints require sign-in; auditor reads (200) but cannot write (403)');

    // Validation on the new endpoints.
    r = await call('/api/contributions', {
      method: 'POST',
      cookie,
      body: { category: 'monthly_dues', amountPesos: 100 },
    });
    assert.equal(r.status, 400, 'income without member or payer rejected');
    r = await call('/api/contributions', {
      method: 'POST',
      cookie,
      body: { category: 'not_a_category', amountPesos: 100, payerName: 'X' },
    });
    assert.equal(r.status, 400, 'unknown income category rejected');
    r = await call('/api/expenses', {
      method: 'POST',
      cookie,
      body: { description: 'No category', amountPesos: 10 },
    });
    assert.equal(r.status, 400, 'expense without category rejected');
    r = await call('/api/expenses', {
      method: 'POST',
      cookie,
      body: { category: 'Utilities', description: 'Zero', amountPesos: 0 },
    });
    assert.equal(r.status, 400, 'zero expense rejected');
    r = await call('/api/patronage', {
      method: 'POST',
      cookie,
      body: {
        memberId: '00000000-0000-4000-8000-000000000000',
        amountPesos: 10,
        idempotencyKey: 'pat-missing-member',
      },
    });
    assert.equal(r.status, 404, 'patronage to unknown member is 404');
    r = await call('/api/patronage', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, amountPesos: 10.123 },
    });
    assert.equal(r.status, 400, 'over-precise patronage amount rejected');
    r = await call('/api/collectibles', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, category: 'bogus', description: 'x', amountPesos: 10 },
    });
    assert.equal(r.status, 400, 'unknown collectible category rejected');
    r = await call('/api/collectibles/pay', {
      method: 'POST',
      cookie,
      body: {
        collectibleId: '00000000-0000-4000-8000-000000000000',
        amountPesos: 10,
        idempotencyKey: 'cp-missing-collectible',
      },
    });
    assert.equal(r.status, 404, 'payment for unknown collectible is 404');
    r = await call('/api/fund/opening', {
      method: 'POST',
      cookie,
      body: { cashPesos: '', collectiblesPesos: '' },
    });
    assert.equal(r.status, 400, 'empty opening balance rejected');
    r = await call('/api/fund/opening', {
      method: 'POST',
      cookie,
      body: { cashPesos: '-5' },
    });
    assert.equal(r.status, 400, 'negative opening balance rejected');
    ok('finance modules validate categories, members, amounts and opening balance');

    // Categorised income from non-members (donations) uses payerName + note.
    r = await call('/api/contributions', {
      method: 'POST',
      cookie,
      body: {
        category: 'donation',
        payerName: 'Barangay donors',
        note: 'Smoke donation',
        amountPesos: 100,
        receivedOn: today,
        method: 'cash',
        idempotencyKey: 'inc-donation',
      },
    });
    assert.equal(r.status, 201, 'donation without member recorded');
    const donationNo = r.json.contribution.contributionNo;
    assert.match(donationNo, /^CON-\d{4}$/, 'donation gets the next contribution number');
    assert.equal(r.json.contribution.category, 'donation');
    assert.equal(r.json.contribution.memberId, null);
    assert.equal(r.json.contribution.payerName, 'Barangay donors');
    assert.equal(r.json.contribution.note, 'Smoke donation');
    assert.equal(r.json.availableFundsCentavos, 1085000, 'cash grew by ₱100');
    r = await call('/api/contributions?limit=200', { cookie: auditorCookie });
    assert.equal(r.status, 200);
    const donationRow = r.json.contributions.find(
      (c: { contributionNo: string }) => c.contributionNo === donationNo,
    );
    assert.ok(donationRow, 'donation appears in income list');
    assert.equal(donationRow.category, 'donation');
    assert.equal(donationRow.memberName, null);
    assert.equal(donationRow.payerName, 'Barangay donors');
    ok('non-member donation accepted with payer name, note and Donations income account');

    // Expense: Dr EXPENSES / Cr CASH_ON_HAND.
    r = await call('/api/expenses', {
      method: 'POST',
      cookie,
      body: {
        category: 'Utilities',
        description: 'Barangay water bill',
        amountPesos: 250,
        paidOn: today,
        method: 'cash',
        payee: 'Barangay treasurer',
        reference: 'OR-100',
        note: 'Smoke expense',
        idempotencyKey: 'exp-1',
      },
    });
    assert.equal(r.status, 201, 'expense recorded');
    const expense = r.json.expense;
    assert.equal(expense.expenseNo, 'EXP-0001');
    assert.equal(expense.category, 'Utilities');
    assert.equal(expense.description, 'Barangay water bill');
    assert.equal(expense.amountCentavos, 25000);
    assert.equal(expense.paidOn, today);
    assert.equal(expense.payee, 'Barangay treasurer');
    assert.equal(expense.reference, 'OR-100');
    assert.ok(expense.recordedByName, 'recorder name included');
    r = await call('/api/expenses', {
      method: 'POST',
      cookie,
      body: {
        category: 'Utilities',
        description: 'Duplicate',
        amountPesos: 250,
        idempotencyKey: 'exp-1',
      },
    });
    assert.equal(r.status, 409, 'duplicate expense blocked (409)');
    r = await call('/api/expenses?limit=2.5', { cookie: auditorCookie });
    assert.equal(r.status, 200, 'auditor lists expenses; fractional limit falls back');
    assert.equal(r.json.expenses.length, 1);
    assert.equal(r.json.expenses[0].expenseNo, 'EXP-0001');
    ok('operating expense recorded (EXP-0001), duplicate blocked, auditor can list');

    // Patronage distribution: Dr PATRONAGE_DISTRIBUTED / Cr CASH_ON_HAND.
    r = await call('/api/patronage', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        amountPesos: 150,
        distributedOn: today,
        method: 'cash',
        reference: 'PAT-REF',
        note: 'Smoke patronage',
        idempotencyKey: 'pat-1',
      },
    });
    assert.equal(r.status, 201, 'patronage recorded');
    const distribution = r.json.distribution;
    assert.equal(distribution.distributionNo, 'PAT-0002', 'auto payoff payout consumed PAT-0001');
    assert.equal(distribution.source, 'manual');
    assert.equal(distribution.memberNo, 'M-0002');
    assert.equal(distribution.memberName, 'Maria Santos');
    assert.equal(distribution.amountCentavos, 15000);
    assert.equal(distribution.distributedOn, today);
    assert.equal(distribution.note, 'Smoke patronage');
    r = await call('/api/patronage', {
      method: 'POST',
      cookie,
      body: { memberId: mariaId, amountPesos: 150, idempotencyKey: 'pat-1' },
    });
    assert.equal(r.status, 409, 'duplicate patronage blocked (409)');
    r = await call('/api/patronage?limit=200', { cookie: auditorCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.distributions.length, 2);
    const manualPatronage = r.json.distributions.find(
      (d: { id: string }) => d.id === distribution.id,
    );
    assert.ok(manualPatronage, 'manual patronage appears in list');
    assert.equal(manualPatronage.distributionNo, 'PAT-0002');
    ok('patronage distribution recorded (PAT-0002), duplicate blocked, auditor can list');

    // Collectibles: charge Dr COLLECTIBLES / Cr income account; payment Dr CASH / Cr COLLECTIBLES.
    r = await call('/api/collectibles', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        category: 'monthly_dues',
        description: 'Unpaid dues - smoke',
        amountPesos: 400,
        chargedOn: today,
        idempotencyKey: 'col-1',
      },
    });
    assert.equal(r.status, 201, 'collectible charged');
    const col = r.json.collectible;
    const colId = col.id;
    assert.equal(col.collectibleNo, 'COL-0004');
    assert.equal(col.memberNo, 'M-0002');
    assert.equal(col.memberName, 'Maria Santos');
    assert.equal(col.category, 'monthly_dues');
    assert.equal(col.amountCentavos, 40000);
    assert.equal(col.paidCentavos, 0);
    assert.equal(col.balanceCentavos, 40000);
    assert.equal(col.status, 'open');
    r = await call('/api/collectibles', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        category: 'monthly_dues',
        description: 'Duplicate',
        amountPesos: 400,
        idempotencyKey: 'col-1',
      },
    });
    assert.equal(r.status, 409, 'duplicate collectible blocked (409)');
    r = await call('/api/collectibles?limit=200', { cookie: auditorCookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.summary, {
      outstandingCentavos: 45000,
      collectibleCount: 3,
      openCount: 3,
    });

    // Overpayment is rejected before any money moves.
    r = await call('/api/collectibles/pay', {
      method: 'POST',
      cookie,
      body: { collectibleId: colId, amountPesos: 400.01, idempotencyKey: 'cp-over-1' },
    });
    assert.equal(r.status, 400, 'collectible overpayment rejected');

    // Partial payment ₱150 → partial.
    r = await call('/api/collectibles/pay', {
      method: 'POST',
      cookie,
      body: {
        collectibleId: colId,
        amountPesos: 150,
        receivedOn: today,
        method: 'cash',
        reference: 'CP-REF-1',
        idempotencyKey: 'cp-1',
      },
    });
    assert.equal(r.status, 201, 'partial collectible payment recorded');
    assert.equal(r.json.payment.paymentNo, 'CP-0001');
    assert.equal(r.json.payment.collectibleNo, 'COL-0004');
    assert.equal(r.json.payment.memberNo, 'M-0002');
    assert.equal(r.json.payment.amountCentavos, 15000);
    assert.equal(r.json.collectible.paidCentavos, 15000);
    assert.equal(r.json.collectible.balanceCentavos, 25000);
    assert.equal(r.json.collectible.status, 'partial');
    r = await call('/api/collectibles/pay', {
      method: 'POST',
      cookie,
      body: { collectibleId: colId, amountPesos: 150, idempotencyKey: 'cp-1' },
    });
    assert.equal(r.status, 409, 'duplicate collectible payment blocked (409)');

    // Remaining ₱250 → paid; further payment conflicts.
    r = await call('/api/collectibles/pay', {
      method: 'POST',
      cookie,
      body: { collectibleId: colId, amountPesos: 250, idempotencyKey: 'cp-2' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.payment.paymentNo, 'CP-0002');
    assert.deepEqual(
      {
        paid: r.json.collectible.paidCentavos,
        balance: r.json.collectible.balanceCentavos,
        status: r.json.collectible.status,
      },
      { paid: 40000, balance: 0, status: 'paid' },
    );
    r = await call('/api/collectibles/pay', {
      method: 'POST',
      cookie,
      body: { collectibleId: colId, amountPesos: 5, idempotencyKey: 'cp-3' },
    });
    assert.equal(r.status, 409, 'fully paid collectible rejects new payments (409)');
    r = await call('/api/collectibles?limit=200', { cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.summary, {
      outstandingCentavos: 5000,
      collectibleCount: 3,
      openCount: 2,
    });
    assert.equal(r.json.collectibles[0].status, 'paid');
    assert.equal(r.json.collectibles[0].paidCentavos, 40000);
    ok('collectible charged, partially and fully paid; overpay > balance blocked and paid item locked');

    // Opening balance: recorded once; Dr CASH / Dr COLLECTIBLES / Cr BEGINNING_CAPITAL.
    const openingOn = addMonths(today, -1);
    r = await call('/api/fund/opening', {
      method: 'POST',
      cookie,
      body: {
        cashPesos: 5000,
        collectiblesPesos: 250,
        occurredOn: openingOn,
        note: 'Smoke opening balance',
        idempotencyKey: 'open-1',
      },
    });
    assert.equal(r.status, 201, 'opening balance recorded');
    const opening = r.json.opening;
    assert.ok(opening.entryNo, 'opening has a journal entry number');
    assert.equal(opening.occurredOn, openingOn);
    assert.equal(opening.cashCentavos, 500000);
    assert.equal(opening.collectiblesCentavos, 25000);
    assert.equal(opening.totalCentavos, 525000);
    assert.equal(opening.note, 'Smoke opening balance');
    assert.ok(opening.createdByName, 'opening records who created it');
    r = await call('/api/fund/opening', {
      method: 'POST',
      cookie,
      body: { cashPesos: 1, occurredOn: today, idempotencyKey: 'open-2' },
    });
    assert.equal(r.status, 409, 'second opening balance blocked (409)');
    r = await call('/api/fund/opening', { cookie: auditorCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.opening.entryNo, opening.entryNo);
    assert.equal(r.json.opening.totalCentavos, 525000);
    ok('opening balance recorded once (JE with beginning capital), second attempt blocked (409)');

    // Audit trail for every new money write.
    const financeAudit = await sql.query(
      `SELECT action, count(*)::int AS n FROM audit_log
        WHERE action IN ('expense.create', 'patronage.create', 'collectible.create',
                         'collectible.payment', 'fund.opening')
        GROUP BY action`,
    );
    const financeAuditCounts = Object.fromEntries(
      financeAudit.rows.map((row: { action: string; n: number }) => [row.action, row.n]),
    );
    assert.deepEqual(financeAuditCounts, {
      'collectible.create': 4,
      'collectible.payment': 2,
      'expense.create': 1,
      'fund.opening': 1,
      'patronage.create': 2,
    });
    const newEntryTypes = await sql.query(
      `SELECT entry_type, count(*)::int AS n FROM journal_entries
        WHERE entry_type IN ('expense', 'patronage_distribution', 'collectible_charge',
                             'collectible_payment', 'opening_balance')
        GROUP BY entry_type`,
    );
    assert.deepEqual(
      Object.fromEntries(
        newEntryTypes.rows.map((row: { entry_type: string; n: number }) => [row.entry_type, row.n]),
      ),
      {
        collectible_charge: 4,
        collectible_payment: 2,
        expense: 1,
        opening_balance: 1,
        patronage_distribution: 2,
      },
    );
    ok('new money writes are audited and post their double-entry journal types');

    // Statements after all finance activity: current-month period, opening last month.
    const monthStart = `${today.slice(0, 7)}-01`;
    r = await call(`/api/reports?from=${monthStart}&to=${today}`, { cookie: auditorCookie });
    assert.equal(r.status, 200, 'monthly report readable');
    const fin = r.json.statements;

    const incomeByAccount = Object.fromEntries(
      fin.income.lines.map((l: { account: string; amountCentavos: number }) => [
        l.account,
        l.amountCentavos,
      ]),
    );
    assert.equal(incomeByAccount.DONATIONS_INCOME, 10000);
    assert.equal(incomeByAccount.MONTHLY_DUES_INCOME, 1245000, 'dues receipts + dues collectible');
    assert.equal(incomeByAccount.INTEREST_INCOME, 40000);
    assert.equal(incomeByAccount.MEMBERSHIP_FEE_INCOME, 5000);
    assert.equal(fin.income.totalIncomeCentavos, 1300000);
    assert.equal(fin.expenses.totalCentavos, 25000);
    assert.deepEqual(fin.expenses.byCategory, [{ category: 'Utilities', amountCentavos: 25000 }]);
    assert.equal(fin.patronageDistributedCentavos, 35000);
    assert.equal(fin.surplusBeforePatronageCentavos, 1275000);
    assert.equal(fin.totalExpensesAndDistributionCentavos, 60000);
    assert.equal(fin.netResultAfterDistributionCentavos, 1240000);

    assert.deepEqual(fin.position, {
      cashOnHandCentavos: 1585000,
      loansReceivableCentavos: 150000,
      otherCollectiblesCentavos: 30000,
      collectiblesAndReceivablesCentavos: 180000,
      totalAssetsCentavos: 1765000,
      beginningCapitalCentavos: 525000,
      netResultCentavos: 1240000,
      capitalAdditionsCentavos: 0,
      endingFundBalanceCentavos: 1765000,
      balanced: true,
    });

    assert.deepEqual(
      fin.trialBalance.rows.map(
        (row: { account: string; debitCentavos: number; creditCentavos: number }) => [
          row.account,
          row.debitCentavos,
          row.creditCentavos,
        ],
      ),
      [
        ['CASH_ON_HAND', 1585000, 0],
        ['LOANS_RECEIVABLE', 150000, 0],
        ['COLLECTIBLES', 30000, 0],
        ['EXPENSES', 25000, 0],
        ['PATRONAGE_DISTRIBUTED', 35000, 0],
        ['BEGINNING_CAPITAL', 0, 525000],
        ['DONATIONS_INCOME', 0, 10000],
        ['MONTHLY_DUES_INCOME', 0, 1245000],
        ['INTEREST_INCOME', 0, 40000],
        ['MEMBERSHIP_FEE_INCOME', 0, 5000],
      ],
    );
    assert.equal(fin.trialBalance.totalDebitCentavos, 1825000);
    assert.equal(fin.trialBalance.totalCreditCentavos, 1825000);
    assert.equal(fin.trialBalance.balanced, true);
    ok('statements reconcile: income, expenses, patronage, position and trial balance');

    // Paper-style financial statements CSV includes every statement.
    r = await call(`/api/reports/export?type=fund&from=${monthStart}&to=${today}`, {
      cookie: auditorCookie,
    });
    assert.equal(r.status, 200, 'financial statements CSV export after finance activity');
    assert.ok(
      (r.headers.get('content-disposition') ?? '').includes(
        `hiusa-financial-statements-${today}.csv`,
      ),
    );
    assert.ok(r.text.includes('Beginning Capital') && r.text.includes('5250.00'));
    assert.ok(r.text.includes('Donations') && r.text.includes('100.00'));
    assert.ok(r.text.includes('Monthly Dues') && r.text.includes('12450.00'));
    assert.ok(r.text.includes('Membership Fee') && r.text.includes('50.00'));
    assert.ok(r.text.includes('TOTAL INCOME') && r.text.includes('13000.00'));
    assert.ok(r.text.includes('- Utilities') && r.text.includes('250.00'));
    assert.ok(r.text.includes('Patronage Distributed to Members') && r.text.includes('350.00'));
    assert.ok(r.text.includes('TOTAL EXPENSES AND DISTRIBUTION') && r.text.includes('600.00'));
    assert.ok(r.text.includes('Net Surplus After Distribution') && r.text.includes('12400.00'));
    assert.ok(r.text.includes('TOTAL ASSETS') && r.text.includes('17650.00'));
    assert.ok(r.text.includes('ENDING FUND BALANCE') && r.text.includes('17650.00'));
    assert.ok(r.text.includes('Debit = Credit'));
    assert.ok(r.text.includes('18250.00'));
    assert.ok(r.text.includes('Books balanced'));
    ok('financial statements CSV carries all paper-style statements and trial balance');

    // Member statement contributions expose the new category/source columns in CSV.
    r = await call(`/api/reports/export?type=member&memberId=${mariaId}`, {
      cookie: auditorCookie,
    });
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('Category') && r.text.includes('Monthly Dues'));
    assert.ok(r.text.includes('CON-0001') && r.text.includes('Maria Santos'));
    ok('member statement CSV includes income category and source');

    // Overdue penalty is assessed, persisted, and allocated before principal/interest.
    const assessedB = expectedAssessed.get('L-0003')!;
    const assessedPenaltyB = assessedB[0].penaltyCentavos;
    assert.ok(assessedPenaltyB > 0, 'L-0003 accrued a monthly penalty');
    r = await call('/api/payments', {
      method: 'POST',
      cookie,
      body: {
        loanId: loanBId,
        amountPesos: assessedPenaltyB / 100,
        method: 'cash',
        receivedOn: today,
        idempotencyKey: 'pay-penalty-b',
      },
    });
    assert.equal(r.status, 201, 'penalty payment accepted');
    assert.equal(r.json.receipt.allocation.penalty, assessedPenaltyB);
    assert.equal(r.json.receipt.allocation.interest, 0);
    assert.equal(r.json.receipt.allocation.principal, 0);
    assert.equal(
      r.json.receipt.loanRemainingBalanceAfterCentavos,
      balB.totalOutstandingCentavos - assessedPenaltyB,
    );
    const persistedB = await sql.query(
      `SELECT ls.penalty_centavos, ls.paid_penalty_centavos,
              l.outstanding_principal_centavos, l.outstanding_interest_centavos,
              l.outstanding_penalty_centavos
         FROM loan_schedule ls
         JOIN loans l ON l.id = ls.loan_id
        WHERE l.id = $1`,
      [loanBId],
    );
    assert.equal(Number(persistedB.rows[0].penalty_centavos), assessedPenaltyB);
    assert.equal(Number(persistedB.rows[0].paid_penalty_centavos), assessedPenaltyB);
    assert.equal(Number(persistedB.rows[0].outstanding_principal_centavos), 50000);
    assert.equal(Number(persistedB.rows[0].outstanding_interest_centavos), 2500);
    assert.equal(Number(persistedB.rows[0].outstanding_penalty_centavos), 0);
    r = await call(`/api/loans/${loanBId}`, { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.loan.outstandingPenaltyCentavos, 0);
    assert.equal(r.json.loan.outstandingPrincipalCentavos, 50000);
    assert.equal(r.json.loan.outstandingInterestCentavos, 2500);
    ok('overdue 10%/month penalty is persisted and allocated first on payment');

    // Monthly dues batch charge: active members only, idempotent per month.
    const duesMonth = today.slice(0, 7);
    r = await call('/api/collectibles/monthly-dues', {
      method: 'POST',
      cookie: auditorCookie,
      body: { month: duesMonth },
    });
    assert.equal(r.status, 403, 'auditor cannot charge monthly dues');
    r = await call('/api/collectibles/monthly-dues', {
      method: 'POST',
      cookie,
      body: { month: '2026-13' },
    });
    assert.equal(r.status, 400, 'invalid dues month rejected');
    r = await call('/api/collectibles/monthly-dues', {
      method: 'POST',
      cookie,
      body: { month: duesMonth },
    });
    assert.equal(r.status, 201, 'monthly dues charged');
    assert.equal(r.json.month, duesMonth);
    assert.equal(r.json.dueDay, 1);
    assert.equal(r.json.dueDate, `${duesMonth}-01`);
    assert.equal(r.json.amountCentavos, 2500);
    assert.equal(r.json.createdCount, 1, 'only active member charged');
    assert.equal(r.json.skippedCount, 0);
    assert.equal(r.json.totalChargedCentavos, 2500);
    assert.equal(r.json.created.length, 1);
    assert.equal(r.json.created[0].memberNo, 'M-0002');
    r = await call('/api/collectibles/monthly-dues', {
      method: 'POST',
      cookie,
      body: { month: duesMonth },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.createdCount, 0);
    assert.equal(r.json.skippedCount, 1);
    assert.equal(r.json.totalChargedCentavos, 0);
    r = await call('/api/collectibles?limit=200', { cookie });
    const duesCharge = r.json.collectibles.find(
      (c: { source: string }) => c.source === 'monthly_dues',
    );
    assert.ok(duesCharge, 'monthly dues collectible listed');
    assert.equal(duesCharge.amountCentavos, 2500);
    assert.equal(duesCharge.periodMonth, duesMonth);
    assert.equal(duesCharge.category, 'monthly_dues');
    ok('monthly dues batch charges active members once per month and is role-restricted');

    // ---------- staff account management (super admin) ----------
    r = await call('/api/users');
    assert.equal(r.status, 401, 'users list requires sign-in');
    r = await call('/api/users', { cookie: auditorCookie });
    assert.equal(r.status, 403, 'auditor cannot list staff accounts');
    r = await call('/api/users', {
      method: 'POST',
      cookie: auditorCookie,
      body: { username: 'nope', displayName: 'Nope', role: 'auditor', password: 'nope-pass-1' },
    });
    assert.equal(r.status, 403, 'auditor cannot create staff accounts');

    r = await call('/api/users', { cookie });
    assert.equal(r.status, 200, 'super admin lists staff accounts');
    assert.ok(r.json.users.some((u: { username: string }) => u.username === 'jessie yurong'));
    assert.ok(Array.isArray(r.json.users));

    r = await call('/api/users', {
      method: 'POST',
      cookie,
      body: {
        username: 'secretary',
        displayName: 'Secretary Test',
        role: 'secretary',
        password: 'secretary-pass-1',
      },
    });
    assert.equal(r.status, 201, 'super admin creates secretary account');
    const secretary = r.json.user;
    assert.equal(secretary.role, 'secretary');
    assert.equal(secretary.email, 'secretary@hiusa.local');
    assert.equal(secretary.isActive, true);
    const secretaryId = secretary.id;

    r = await call('/api/users', {
      method: 'POST',
      cookie,
      body: {
        username: 'secretary',
        displayName: 'Duplicate',
        role: 'auditor',
        password: 'secretary-pass-1',
      },
    });
    assert.equal(r.status, 409, 'duplicate username rejected');
    r = await call('/api/users', {
      method: 'POST',
      cookie,
      body: {
        username: 'bad-role',
        displayName: 'Bad Role',
        role: 'admin',
        password: 'secretary-pass-1',
      },
    });
    assert.equal(r.status, 400, 'unknown role rejected');
    r = await call('/api/users', {
      method: 'POST',
      cookie,
      body: {
        username: 'short-pass',
        displayName: 'Short Pass',
        role: 'treasurer',
        password: 'short',
      },
    });
    assert.equal(r.status, 400, 'short password rejected');
    ok('super admin creates staff accounts; duplicates, bad roles and short passwords rejected');

    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'secretary', password: 'secretary-pass-1' },
    });
    assert.equal(r.status, 200, 'secretary signs in');
    assert.equal(r.json.user.role, 'secretary');
    let secretaryCookie = (r.headers.get('set-cookie') ?? '').split(';')[0];

    r = await call('/api/users', { cookie: secretaryCookie });
    assert.equal(r.status, 403, 'secretary cannot list staff accounts');
    r = await call('/api/users', {
      method: 'POST',
      cookie: secretaryCookie,
      body: { username: 'x', displayName: 'X', role: 'auditor', password: 'password-1' },
    });
    assert.equal(r.status, 403, 'secretary cannot create staff accounts');

    r = await call('/api/members', {
      method: 'POST',
      cookie: secretaryCookie,
      body: { fullName: 'Secretary Created Member', phone: '09170001111' },
    });
    assert.equal(r.status, 201, 'secretary can create members');
    const secretaryMemberId = r.json.member.id;
    r = await call(`/api/members/${secretaryMemberId}`, {
      method: 'PATCH',
      cookie: secretaryCookie,
      body: { notes: 'Updated by secretary' },
    });
    assert.equal(r.status, 200, 'secretary can edit members');

    r = await call('/api/attendance', {
      method: 'POST',
      cookie: secretaryCookie,
      body: {
        meetingDate: addDays(today, 5),
        title: 'Secretary recorded meeting',
        records: [{ memberId: secretaryMemberId, status: 'present' }],
      },
    });
    assert.equal(r.status, 201, 'secretary can record attendance');
    const secretaryMeetingId = r.json.meeting.id;
    r = await call(`/api/attendance/${secretaryMeetingId}`, {
      method: 'PATCH',
      cookie: secretaryCookie,
      body: { title: 'Secretary edited meeting' },
    });
    assert.equal(r.status, 200, 'secretary can edit attendance');

    for (const [path, body] of [
      ['/api/contributions', { category: 'donation', payerName: 'X', amountPesos: 10, receivedOn: today }],
      ['/api/expenses', { category: 'Supplies', description: 'X', amountPesos: 10, paidOn: today }],
      ['/api/settings', { effectiveFrom: today, maxLoanPesos: 10000 }],
      ['/api/patronage', { memberId: secretaryMemberId, amountPesos: 10, distributedOn: today }],
    ] as const) {
      r = await call(path, { method: 'POST', cookie: secretaryCookie, body });
      assert.equal(r.status, 403, `secretary cannot write ${path}`);
    }
    r = await call('/api/reports', { cookie: secretaryCookie });
    assert.equal(r.status, 200, 'secretary can read reports');
    r = await call('/api/audit', { cookie: secretaryCookie });
    assert.equal(r.status, 200, 'secretary can read audit trail');
    ok('secretary writes members/attendance; blocked from finance writes and user management');

    // ---------- loan requests and approval workflow ----------
    const financialCountsBefore = await sql.query<{
      entries: number;
      lines: number;
      loans: number;
      payments: number;
      contributions: number;
      expenses: number;
    }>(
      `SELECT (SELECT count(*)::int FROM journal_entries) AS entries,
              (SELECT count(*)::int FROM journal_lines) AS lines,
              (SELECT count(*)::int FROM loans) AS loans,
              (SELECT count(*)::int FROM payments) AS payments,
              (SELECT count(*)::int FROM fund_contributions) AS contributions,
              (SELECT count(*)::int FROM expenses) AS expenses`,
    );

    const validLoanBody = {
      memberId: mariaId,
      loanAmountPesos: 5000,
      termMonths: 10,
      purpose: 'Working capital',
      remarks: 'Urgent',
      requestDate: today,
    };

    r = await call('/api/loan-requests');
    assert.equal(r.status, 401, 'loan requests require sign-in');
    r = await call('/api/loan-requests', { cookie: auditorCookie });
    assert.equal(r.status, 403, 'auditor cannot list loan requests');
    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie: auditorCookie,
      body: validLoanBody,
    });
    assert.equal(r.status, 403, 'auditor cannot create loan requests');

    const invalidLoanBodies: Array<[string, Record<string, unknown>]> = [
      ['missing member', { ...validLoanBody, memberId: '' }],
      ['unknown member', { ...validLoanBody, memberId: '00000000-0000-0000-0000-000000000000' }],
      ['missing term', { ...validLoanBody, termMonths: '' }],
      ['zero term', { ...validLoanBody, termMonths: 0 }],
      ['term too long', { ...validLoanBody, termMonths: 61 }],
      ['non-multiple term', { ...validLoanBody, termMonths: 4 }],
      ['missing purpose', { ...validLoanBody, purpose: '' }],
      ['zero amount', { ...validLoanBody, loanAmountPesos: 0 }],
      ['negative amount', { ...validLoanBody, loanAmountPesos: -5 }],
      ['invalid amount', { ...validLoanBody, loanAmountPesos: 'abc' }],
      ['invalid date', { ...validLoanBody, requestDate: '2026-02-30' }],
    ];
    for (const [label, body] of invalidLoanBodies) {
      r = await call('/api/loan-requests', {
        method: 'POST',
        cookie: secretaryCookie,
        body,
      });
      assert.equal(r.status, 400, `loan request validation rejects ${label}`);
    }

    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie: secretaryCookie,
      body: {
        ...validLoanBody,
        requesterId: '00000000-0000-0000-0000-000000000000',
        requesterName: 'Spoofed Name',
        requesterRole: 'super_admin',
      },
    });
    assert.equal(r.status, 201, 'secretary files own loan request');
    const secretaryRequest = r.json.request;
    assert.equal(secretaryRequest.requestNo, 'LR-0001');
    assert.equal(secretaryRequest.status, 'PENDING');
    assert.equal(secretaryRequest.requesterId, secretaryId);
    assert.equal(secretaryRequest.requesterName, 'Secretary Test');
    assert.equal(secretaryRequest.requesterRole, 'secretary');
    assert.equal(secretaryRequest.memberId, mariaId);
    assert.equal(secretaryRequest.termMonths, 10);
    assert.equal(secretaryRequest.loanAmountCentavos, 500000);
    assert.equal(secretaryRequest.purpose, 'Working capital');
    assert.equal(secretaryRequest.remarks, 'Urgent');
    assert.equal(secretaryRequest.requestDate, today);
    assert.equal(secretaryRequest.approverId, null);
    assert.equal(secretaryRequest.approvedOn, null);
    assert.equal(secretaryRequest.approvedAt, null);
    assert.equal(secretaryRequest.rejectionReason, null);

    r = await call('/api/loan-requests', { cookie: secretaryCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.requests.length, 1);
    assert.equal(r.json.requests[0].id, secretaryRequest.id);
    r = await call(`/api/loan-requests/${secretaryRequest.id}`, { cookie: secretaryCookie });
    assert.equal(r.status, 200);
    r = await call(`/api/loan-requests/${secretaryRequest.id}`, {
      method: 'PATCH',
      cookie: secretaryCookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 403, 'secretary cannot approve loan requests');
    r = await call('/api/loan-requests/badge', { cookie: secretaryCookie });
    assert.equal(r.status, 403, 'secretary cannot read reviewer badge');

    // Create a separate treasurer account to verify own-only views and president approvals.
    r = await call('/api/users', {
      method: 'POST',
      cookie,
      body: {
        username: 'treasurer2',
        displayName: 'Treasurer Two',
        role: 'treasurer',
        password: 'treasurer2-pass-1',
      },
    });
    assert.equal(r.status, 201, 'super admin creates treasurer account');
    const treasurer2Id = r.json.user.id;
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'treasurer2', password: 'treasurer2-pass-1' },
    });
    assert.equal(r.status, 200);
    const treasurer2Cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];

    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: { ...validLoanBody, purpose: 'Treasurer loan' },
    });
    assert.equal(r.status, 201, 'treasurer files own loan request');
    const treasurerRequest = r.json.request;
    assert.equal(treasurerRequest.requestNo, 'LR-0002');
    assert.equal(treasurerRequest.requesterId, treasurer2Id);
    assert.equal(treasurerRequest.requesterName, 'Treasurer Two');
    assert.equal(treasurerRequest.requesterRole, 'treasurer');

    r = await call('/api/loan-requests', { cookie: treasurer2Cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.requests.length, 1, 'treasurer sees only own request');
    assert.equal(r.json.requests[0].id, treasurerRequest.id);
    r = await call(`/api/loan-requests/${secretaryRequest.id}`, { cookie: treasurer2Cookie });
    assert.equal(r.status, 403, 'treasurer cannot view another officer request');
    r = await call(`/api/loan-requests/${secretaryRequest.id}`, {
      method: 'PATCH',
      cookie: treasurer2Cookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 403, 'treasurer cannot approve loan requests');
    r = await call('/api/loan-requests/badge', { cookie: treasurer2Cookie });
    assert.equal(r.status, 403, 'treasurer cannot read reviewer badge');

    // President account.
    r = await call('/api/users', {
      method: 'POST',
      cookie,
      body: {
        username: 'president',
        displayName: 'President One',
        role: 'president',
        password: 'president-pass-1',
      },
    });
    assert.equal(r.status, 201, 'super admin creates president account');
    assert.equal(r.json.user.role, 'president');
    const presidentId = r.json.user.id;
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'president', password: 'president-pass-1' },
    });
    assert.equal(r.status, 200);
    const presidentCookie = (r.headers.get('set-cookie') ?? '').split(';')[0];

    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie: presidentCookie,
      body: {
        ...validLoanBody,
        purpose: 'President loan',
        loanAmountPesos: '75.50',
      },
    });
    assert.equal(r.status, 201, 'president files own loan request');
    const presidentRequest = r.json.request;
    assert.equal(presidentRequest.requestNo, 'LR-0003');
    assert.equal(presidentRequest.requesterId, presidentId);
    assert.equal(presidentRequest.requesterName, 'President One');
    assert.equal(presidentRequest.requesterRole, 'president');
    assert.equal(presidentRequest.loanAmountCentavos, 7550);

    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie,
      body: validLoanBody,
    });
    assert.equal(r.status, 403, 'super admin does not file loan requests');

    r = await call('/api/loan-requests', { cookie: presidentCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.requests.length, 3, 'president sees all officer requests');
    r = await call('/api/loan-requests', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.requests.length, 3, 'super admin sees all loan requests');

    // Badge counts: pending requests awaiting each reviewer.
    r = await call('/api/loan-requests/badge', { cookie: presidentCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.count, 2, 'president badge excludes own request');
    r = await call('/api/loan-requests/badge', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.count, 3, 'super admin sees all pending requests');

    // Self-approval prevention.
    r = await call(`/api/loan-requests/${presidentRequest.id}`, {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 403, 'president cannot approve own request');
    r = await call(`/api/loan-requests/${presidentRequest.id}`, {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'reject', rejectionReason: 'Self reject' },
    });
    assert.equal(r.status, 403, 'president cannot reject own request');

    // President approves another officer's request, then duplicate approval is rejected.
    r = await call(`/api/loan-requests/${secretaryRequest.id}`, {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 200, 'president approves secretary request');
    const approvedSecretary = r.json.request;
    assert.equal(approvedSecretary.status, 'APPROVED');
    assert.equal(approvedSecretary.approverId, presidentId);
    assert.equal(approvedSecretary.approverName, 'President One');
    assert.equal(approvedSecretary.approvedOn, today);
    assert.ok(
      typeof approvedSecretary.approvedAt === 'string' &&
        !Number.isNaN(Date.parse(approvedSecretary.approvedAt)),
      'approval timestamp stored',
    );
    assert.equal(approvedSecretary.rejectionReason, null);
    r = await call(`/api/loan-requests/${secretaryRequest.id}`, {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 409, 'duplicate approval prevented');
    r = await call(`/api/loan-requests/${secretaryRequest.id}`, {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'reject', rejectionReason: 'Too late' },
    });
    assert.equal(r.status, 409, 'processed request cannot be rejected');

    r = await call('/api/loan-requests/badge', { cookie: presidentCookie });
    assert.equal(r.json.count, 1, 'president badge decrements after approval');
    r = await call('/api/loan-requests/badge', { cookie });
    assert.equal(r.json.count, 2, 'super admin badge decrements after approval');

    // Rejection requires a reason and stores approver / date / reason.
    for (const reasonBody of [{ action: 'reject' }, { action: 'reject', rejectionReason: '   ' }]) {
      r = await call(`/api/loan-requests/${treasurerRequest.id}`, {
        method: 'PATCH',
        cookie: presidentCookie,
        body: reasonBody,
      });
      assert.equal(r.status, 400, 'rejection reason is required');
    }
    r = await call(`/api/loan-requests/${treasurerRequest.id}`, {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'reject', rejectionReason: 'Not enough loan details' },
    });
    assert.equal(r.status, 200, 'president rejects treasurer request');
    const rejectedTreasurer = r.json.request;
    assert.equal(rejectedTreasurer.status, 'REJECTED');
    assert.equal(rejectedTreasurer.approverId, presidentId);
    assert.equal(rejectedTreasurer.approvedOn, today);
    assert.ok(typeof rejectedTreasurer.approvedAt === 'string');
    assert.equal(rejectedTreasurer.rejectionReason, 'Not enough loan details');

    r = await call('/api/loan-requests/badge', { cookie: presidentCookie });
    assert.equal(r.json.count, 0, 'president badge hides when nothing awaits approval');
    r = await call('/api/loan-requests/badge', { cookie });
    assert.equal(r.json.count, 1, 'only president request awaits super admin');

    // A second president's request cannot be decided by another president.
    r = await call('/api/users', {
      method: 'POST',
      cookie,
      body: {
        username: 'president2',
        displayName: 'President Two',
        role: 'president',
        password: 'president2-pass-1',
      },
    });
    assert.equal(r.status, 201, 'super admin creates second president account');
    const president2Id = r.json.user.id;
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'president2', password: 'president2-pass-1' },
    });
    assert.equal(r.status, 200);
    const president2Cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie: president2Cookie,
      body: { ...validLoanBody, purpose: 'President two loan' },
    });
    assert.equal(r.status, 201);
    const president2Request = r.json.request;
    assert.equal(president2Request.requestNo, 'LR-0004');
    assert.equal(president2Request.requesterId, president2Id);

    r = await call(`/api/loan-requests/${president2Request.id}`, {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 403, 'president cannot approve another president request');
    r = await call('/api/loan-requests/badge', { cookie: presidentCookie });
    assert.equal(r.json.count, 0, 'president badge excludes president requests');
    r = await call('/api/loan-requests/badge', { cookie });
    assert.equal(r.json.count, 2, 'super admin sees both president requests');

    r = await call('/api/loan-requests/badge', { cookie: president2Cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.count, 0, 'second president sees no requests awaiting them');

    // President requests require super admin approval.
    const adminRow = await sql.query<{ id: string }>(
      `SELECT id FROM users WHERE lower(username) = lower('jessie yurong')`,
    );
    const superAdminId = adminRow.rows[0].id;
    for (const [request, label] of [
      [presidentRequest, 'president one'],
      [president2Request, 'president two'],
    ] as const) {
      r = await call(`/api/loan-requests/${request.id}`, {
        method: 'PATCH',
        cookie,
        body: { action: 'approve' },
      });
      assert.equal(r.status, 200, `super admin approves ${label} request`);
      assert.equal(r.json.request.status, 'APPROVED');
      assert.equal(r.json.request.approverId, superAdminId);
      assert.equal(r.json.request.approvedOn, today);
      assert.ok(typeof r.json.request.approvedAt === 'string');
      r = await call(`/api/loan-requests/${request.id}`, {
        method: 'PATCH',
        cookie,
        body: { action: 'approve' },
      });
      assert.equal(r.status, 409, `duplicate approval of ${label} request prevented`);
    }
    r = await call('/api/loan-requests/badge', { cookie });
    assert.equal(r.json.count, 0, 'super admin badge clears at zero');

    // Filters, scoping, and missing ids.
    r = await call('/api/loan-requests', { cookie: secretaryCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.requests.length, 1, 'secretary still sees only own request');
    assert.equal(r.json.requests[0].status, 'APPROVED');
    r = await call('/api/loan-requests?status=APPROVED', { cookie: presidentCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.requests.length, 3);
    assert.ok(r.json.requests.every((x: { status: string }) => x.status === 'APPROVED'));
    r = await call('/api/loan-requests?status=REJECTED', { cookie: presidentCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.requests.length, 1);
    assert.equal(r.json.requests[0].id, treasurerRequest.id);
    r = await call('/api/loan-requests?status=DONE', { cookie: presidentCookie });
    assert.equal(r.status, 400, 'invalid status filter rejected');
    r = await call('/api/loan-requests/not-a-uuid', { cookie: presidentCookie });
    assert.equal(r.status, 404, 'invalid loan request id returns 404');
    r = await call('/api/loan-requests/00000000-0000-0000-0000-000000000000', {
      method: 'PATCH',
      cookie: presidentCookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 404, 'missing loan request returns 404');
    ok('loan request roles, validation, self-approval and duplicate-decision protections');

    // No fund accounting entries or deductions are created by loan requests.
    const financialCountsAfter = await sql.query<{
      entries: number;
      lines: number;
      loans: number;
      payments: number;
      contributions: number;
      expenses: number;
    }>(
      `SELECT (SELECT count(*)::int FROM journal_entries) AS entries,
              (SELECT count(*)::int FROM journal_lines) AS lines,
              (SELECT count(*)::int FROM loans) AS loans,
              (SELECT count(*)::int FROM payments) AS payments,
              (SELECT count(*)::int FROM fund_contributions) AS contributions,
              (SELECT count(*)::int FROM expenses) AS expenses`,
    );
    assert.deepEqual(
      financialCountsAfter.rows[0],
      financialCountsBefore.rows[0],
      'loan requests and approvals do not post journal entries or move fund balances',
    );

    r = await call('/api/audit?entityType=loan_request&limit=100', { cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.entries.length, 8, 'four creates, three approvals, one rejection audited');
    const loanAuditEntries = r.json.entries as Array<{
      action: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
      actorLabel: string | null;
    }>;
    for (const action of ['loan_request.create', 'loan_request.approve', 'loan_request.reject']) {
      assert.ok(
        loanAuditEntries.some((entry) => entry.action === action),
        `loan request audit includes ${action}`,
      );
    }
    assert.equal(
      loanAuditEntries.filter((entry) => entry.action === 'loan_request.create').length,
      4,
    );
    assert.equal(
      loanAuditEntries.filter((entry) => entry.action === 'loan_request.approve').length,
      3,
    );
    assert.equal(
      loanAuditEntries.filter((entry) => entry.action === 'loan_request.reject').length,
      1,
    );
    const rejectAudit = loanAuditEntries.find((entry) => entry.action === 'loan_request.reject');
    assert.ok(rejectAudit, 'rejection audit exists');
    assert.equal(rejectAudit.before?.status, 'PENDING');
    assert.equal(rejectAudit.after?.status, 'REJECTED');
    assert.equal(rejectAudit.after?.rejectionReason, 'Not enough loan details');
    assert.ok(
      typeof rejectAudit.actorLabel === 'string' && rejectAudit.actorLabel.includes('President One'),
      'rejection audit records the approver',
    );
    ok('loan request badge counts and audit trail verified; fund accounting untouched');

    // ---------- issuing loans from requests and exceptions ----------
    // Small approved request for a clean issuance (funds are tight after L-0001).
    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: { ...validLoanBody, loanAmountPesos: 1000, termMonths: 5, purpose: 'Request issuance test' },
    });
    assert.equal(r.status, 201, 'treasurer files issuance request');
    const issueRequest = r.json.request;
    assert.equal(issueRequest.loanAmountCentavos, 100000);
    r = await call(`/api/loan-requests/${issueRequest.id}`, {
      method: 'PATCH',
      cookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 200, 'super admin approves issuance request');

    r = await call('/api/loans', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: {
        memberId: mariaId,
        principalPesos: 1000,
        termMonths: 5,
        issuedOn: today,
        purpose: 'Request issuance test',
        loanRequestId: issueRequest.id,
        idempotencyKey: 'loan-from-request-1',
      },
    });
    assert.equal(r.status, 201, 'treasurer issues loan from approved request');
    const fromRequestLoan = r.json.loan;
    assert.equal(fromRequestLoan.loanRequestId, issueRequest.id);
    assert.equal(fromRequestLoan.loanRequestNo, issueRequest.requestNo);
    assert.equal(fromRequestLoan.issuedByName, 'Treasurer Two');
    assert.equal(fromRequestLoan.exceptionReason, null);

    r = await call(`/api/loan-requests/${issueRequest.id}`, { cookie: presidentCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.request.status, 'FULFILLED');
    assert.equal(r.json.request.loanId, fromRequestLoan.id);
    assert.equal(r.json.request.loanNo, fromRequestLoan.loanNo);

    r = await call('/api/loans', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: {
        memberId: mariaId,
        principalPesos: 1000,
        termMonths: 5,
        issuedOn: today,
        purpose: 'Request issuance test',
        loanRequestId: issueRequest.id,
        idempotencyKey: 'loan-from-request-2',
      },
    });
    assert.equal(r.status, 409, 'fulfilled request cannot be issued twice');

    // President cannot issue, even from an approved request.
    r = await call('/api/loans', {
      method: 'POST',
      cookie: presidentCookie,
      body: {
        memberId: mariaId,
        principalPesos: 1000,
        termMonths: 5,
        issuedOn: today,
        purpose: 'President issue attempt',
        loanRequestId: issueRequest.id,
      },
    });
    assert.equal(r.status, 403, 'president cannot issue a loan');

    // Super admin is not a normal issuer either.
    r = await call('/api/loans', {
      method: 'POST',
      cookie,
      body: {
        memberId: mariaId,
        principalPesos: 1000,
        termMonths: 5,
        issuedOn: today,
        purpose: 'Super admin issue attempt',
        loanRequestId: issueRequest.id,
      },
    });
    assert.equal(r.status, 403, 'super admin cannot issue from a request');

    // Amount/term must match the approved request.
    r = await call('/api/loan-requests', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: { ...validLoanBody, loanAmountPesos: 3000, termMonths: 5, purpose: 'Mismatch test' },
    });
    assert.equal(r.status, 201, 'treasurer files mismatch request');
    const mismatchRequest = r.json.request;
    r = await call(`/api/loan-requests/${mismatchRequest.id}`, {
      method: 'PATCH',
      cookie,
      body: { action: 'approve' },
    });
    assert.equal(r.status, 200, 'super admin approves mismatch request');

    r = await call('/api/loans', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: {
        memberId: mariaId,
        principalPesos: 3001,
        termMonths: 5,
        issuedOn: today,
        purpose: 'Mismatch test',
        loanRequestId: mismatchRequest.id,
        idempotencyKey: 'loan-mismatch-amount',
      },
    });
    assert.equal(r.status, 400, 'amount must match approved request');

    r = await call('/api/loans', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: {
        memberId: mariaId,
        principalPesos: 3000,
        termMonths: 10,
        issuedOn: today,
        purpose: 'Mismatch test',
        loanRequestId: mismatchRequest.id,
        idempotencyKey: 'loan-mismatch-term',
      },
    });
    assert.equal(r.status, 400, 'term must match approved request');

    // Exception requires a reason; super admin can log an exception with a reason.
    r = await call('/api/loans', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: {
        memberId: mariaId,
        principalPesos: 1000,
        termMonths: 5,
        issuedOn: today,
        purpose: 'No exception reason',
      },
    });
    assert.equal(r.status, 400, 'manual loan requires an exception reason');

    r = await call('/api/loans', {
      method: 'POST',
      cookie: treasurer2Cookie,
      body: {
        memberId: mariaId,
        principalPesos: 500,
        termMonths: 5,
        issuedOn: today,
        purpose: 'Exception loan',
        exceptionReason: 'Member needed cash for a school fee',
        idempotencyKey: 'loan-exception-1',
      },
    });
    assert.equal(r.status, 201, 'treasurer logs exception loan with reason');
    const exceptionLoan = r.json.loan;
    assert.equal(exceptionLoan.loanRequestId, null);
    assert.equal(exceptionLoan.loanRequestNo, null);
    assert.equal(exceptionLoan.exceptionReason, 'Member needed cash for a school fee');
    assert.equal(exceptionLoan.issuedByName, 'Treasurer Two');

    // Request and loan records expose the link and source.
    r = await call(`/api/loan-requests?status=FULFILLED&scope=all`, { cookie: presidentCookie });
    assert.equal(r.status, 200);
    const fulfilled = r.json.requests.find((x: { id: string }) => x.id === issueRequest.id);
    assert.ok(fulfilled, 'fulfilled request appears in list');
    assert.equal(fulfilled.status, 'FULFILLED');
    assert.equal(fulfilled.loanNo, fromRequestLoan.loanNo);

    r = await call(`/api/loans/${fromRequestLoan.id}`, { cookie: treasurer2Cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.loan.loanRequestId, issueRequest.id);
    assert.equal(r.json.loan.loanRequestNo, issueRequest.requestNo);
    assert.equal(r.json.loan.issuedByName, 'Treasurer Two');

    r = await call(`/api/loans/${exceptionLoan.id}`, { cookie: treasurer2Cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.loan.loanRequestId, null);
    assert.equal(r.json.loan.exceptionReason, 'Member needed cash for a school fee');

    r = await call('/api/audit?entityType=loan&limit=100', { cookie });
    assert.equal(r.status, 200);
    const loanAudit = r.json.entries as Array<{ action: string; after: Record<string, unknown> | null }>;
    assert.ok(
      loanAudit.some((entry) => entry.action === 'loan.create' && entry.after?.source === 'request'),
      'loan audit records request source',
    );
    assert.ok(
      loanAudit.some((entry) => entry.action === 'loan.create' && entry.after?.source === 'exception'),
      'loan audit records exception source',
    );
    r = await call('/api/audit?entityType=loan_request&limit=100', { cookie });
    assert.equal(r.status, 200);
    assert.ok(
      (r.json.entries as Array<{ action: string }>).some(
        (entry) => entry.action === 'loan_request.fulfil',
      ),
      'fulfilment is audited on the request',
    );
    ok('loans issue from requests or logged exceptions; links, roles, mismatches and audit verified');

    // Reset password + profile edit + deactivate/reactivate lifecycle.
    r = await call(`/api/users/${secretaryId}`, {
      method: 'PATCH',
      cookie,
      body: { password: 'secretary-new-1' },
    });
    assert.equal(r.status, 200, 'super admin resets password');
    assert.equal(r.json.passwordReset, true);
    r = await call('/api/auth/me', { cookie: secretaryCookie });
    assert.equal(r.status, 401, 'password reset revokes existing sessions');
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'secretary', password: 'secretary-pass-1' },
    });
    assert.equal(r.status, 401, 'old password no longer works');
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'secretary', password: 'secretary-new-1' },
    });
    assert.equal(r.status, 200, 'new password works');
    secretaryCookie = (r.headers.get('set-cookie') ?? '').split(';')[0];

    r = await call(`/api/users/${secretaryId}`, {
      method: 'PATCH',
      cookie,
      body: {
        username: 'secretary updated',
        displayName: 'Secretary Updated',
        email: 'secretary.updated@hiusa.test',
        role: 'treasurer',
      },
    });
    assert.equal(r.status, 200, 'super admin edits profile and role');
    assert.equal(r.json.user.username, 'secretary updated');
    assert.equal(r.json.user.email, 'secretary.updated@hiusa.test');
    assert.equal(r.json.user.role, 'treasurer');

    r = await call(`/api/users/${secretaryId}`, {
      method: 'PATCH',
      cookie,
      body: { isActive: false },
    });
    assert.equal(r.status, 200, 'super admin deactivates account');
    assert.equal(r.json.user.isActive, false);
    r = await call('/api/auth/me', { cookie: secretaryCookie });
    assert.equal(r.status, 401, 'deactivation revokes existing sessions');
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'secretary updated', password: 'secretary-new-1' },
    });
    assert.equal(r.status, 401, 'deactivated account cannot sign in');
    r = await call(`/api/users/${secretaryId}`, {
      method: 'PATCH',
      cookie,
      body: { isActive: true },
    });
    assert.equal(r.status, 200, 'super admin reactivates account');
    r = await call('/api/auth/login', {
      method: 'POST',
      body: { username: 'secretary updated', password: 'secretary-new-1' },
    });
    assert.equal(r.status, 200, 'reactivated account can sign in again');
    ok('password reset, profile/role edit, deactivate and reactivate work and revoke sessions');

    // Self-protection and audit verification.
    const adminUser = await sql.query<{ id: string }>(
      `SELECT id FROM users WHERE lower(username) = lower('jessie yurong')`,
    );
    const adminId = adminUser.rows[0].id;
    r = await call(`/api/users/${adminId}`, {
      method: 'PATCH',
      cookie,
      body: { isActive: false },
    });
    assert.equal(r.status, 400, 'cannot deactivate own account');
    r = await call(`/api/users/${adminId}`, {
      method: 'PATCH',
      cookie,
      body: { role: 'auditor' },
    });
    assert.equal(r.status, 400, 'cannot change own super admin role');
    r = await call('/api/users/not-a-uuid', { cookie });
    assert.equal(r.status, 404, 'invalid user id returns 404');
    r = await call('/api/users/00000000-0000-0000-0000-000000000000', { cookie });
    assert.equal(r.status, 404, 'missing user returns 404');

    r = await call('/api/audit?entityType=user&limit=100', { cookie });
    assert.equal(r.status, 200);
    const userAuditActions = r.json.entries.map((e: { action: string }) => e.action);
    for (const action of [
      'user.create',
      'user.update',
      'user.reset_password',
      'user.activate',
      'user.deactivate',
    ]) {
      assert.ok(userAuditActions.includes(action), `audit includes ${action}`);
    }
    const userAuditText = JSON.stringify(r.json.entries);
    assert.ok(!userAuditText.includes('$argon2'), 'audit never exposes password hashes');
    assert.ok(!userAuditText.includes('password_hash'), 'audit never exposes password_hash field');
    ok('self-protections enforced; staff account audit trail recorded without password data');

    // ---------- patronage batch worksheet ----------
    const batchPeriod = { periodStart: '2000-01-01', periodEnd: today };
    r = await call('/api/patronage/batches/preview', {
      method: 'POST',
      cookie: auditorCookie,
      body: { ...batchPeriod, poolPesos: 100 },
    });
    assert.equal(r.status, 403, 'auditor cannot preview a patronage batch');
    r = await call('/api/patronage/batches/preview', {
      method: 'POST',
      cookie,
      body: { ...batchPeriod, poolPesos: 100 },
    });
    assert.equal(r.status, 200, 'treasurer previews a patronage batch');
    const batchPreview = r.json.preview;
    assert.ok(batchPreview.rows.length > 0, 'batch preview has at least one recipient');
    assert.ok(batchPreview.totalBasisCentavos > 0, 'batch preview has an interest basis');
    const previewPool = batchPreview.rows.reduce(
      (sum: number, row: { amountCentavos: number }) => sum + row.amountCentavos,
      0,
    );
    assert.equal(previewPool, 10000, 'batch preview allocations sum to the pool');
    assert.ok(batchPreview.availableCashCentavos >= 10000, 'batch preview reports available cash');
    r = await call('/api/patronage/batches', {
      method: 'POST',
      cookie,
      body: {
        ...batchPeriod,
        poolPesos: ((batchPreview.availableCashCentavos + 1) / 100).toFixed(2),
        distributedOn: today,
        method: 'cash',
        idempotencyKey: 'pat-batch-too-big',
      },
    });
    assert.equal(r.status, 400, 'batch pool above available cash is blocked');
    r = await call('/api/patronage/batches', {
      method: 'POST',
      cookie,
      body: {
        ...batchPeriod,
        poolPesos: 100,
        distributedOn: today,
        method: 'cash',
        reference: 'BATCH-REF',
        note: 'Smoke batch',
        idempotencyKey: 'pat-batch-1',
      },
    });
    assert.equal(r.status, 201, 'patronage batch recorded');
    const batch = r.json.batch;
    assert.match(batch.batchNo, /^PAB-\d{4}$/, 'batch gets a PAB number');
    assert.equal(batch.poolCentavos, 10000);
    assert.equal(batch.totalBasisCentavos, batchPreview.totalBasisCentavos);
    assert.equal(batch.distributionCount, batchPreview.rows.length);
    assert.equal(batch.note, 'Smoke batch');
    r = await call('/api/patronage/batches', {
      method: 'POST',
      cookie,
      body: {
        ...batchPeriod,
        poolPesos: 100,
        distributedOn: today,
        idempotencyKey: 'pat-batch-1',
      },
    });
    assert.equal(r.status, 409, 'duplicate batch idempotency key blocked');
    r = await call('/api/patronage/batches', {
      method: 'POST',
      cookie,
      body: {
        ...batchPeriod,
        poolPesos: 100,
        distributedOn: today,
        idempotencyKey: 'pat-batch-2',
      },
    });
    assert.equal(r.status, 409, 'overlapping batch period blocked');
    r = await call('/api/patronage?limit=200', { cookie: auditorCookie });
    assert.equal(r.status, 200);
    assert.ok(
      r.json.batches.some((b: { id: string }) => b.id === batch.id),
      'batch appears in patronage list',
    );
    const batchDistributions = r.json.distributions.filter(
      (d: { batchId: string | null }) => d.batchId === batch.id,
    );
    assert.equal(batchDistributions.length, batch.distributionCount);
    assert.equal(
      batchDistributions.reduce(
        (sum: number, d: { amountCentavos: number }) => sum + d.amountCentavos,
        0,
      ),
      10000,
    );
    assert.ok(
      batchDistributions.every(
        (d: { source: string; basisCentavos: number; batchNo: string }) =>
          d.source === 'batch' && d.basisCentavos > 0 && d.batchNo === batch.batchNo,
      ),
      'batch distributions carry their batch source, basis and number',
    );
    const batchLines = await sql.query(
      `SELECT l.account, l.debit_centavos, l.credit_centavos
         FROM journal_lines l
        WHERE l.journal_entry_id = $1
        ORDER BY l.account`,
      [batch.journalEntryId],
    );
    assert.deepEqual(
      batchLines.rows.map((row: { account: string; debit_centavos: string; credit_centavos: string }) => [
        row.account,
        Number(row.debit_centavos),
        Number(row.credit_centavos),
      ]),
      [
        ['CASH_ON_HAND', 0, 10000],
        ['PATRONAGE_DISTRIBUTED', 10000, 0],
      ],
      'batch posts one balanced journal entry',
    );
    const batchAudit = await sql.query(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE action = 'patronage.batch.create' AND entity_id = $1`,
      [batch.id],
    );
    assert.equal(batchAudit.rows[0].n, 1, 'batch creation is audited once');
    ok('patronage batch previews, blocks overdraw/overlap/duplicates, posts one entry and lists');

    // ---------- unified finance history ----------
    r = await call('/api/finance/history?limit=200', { cookie });
    assert.equal(r.status, 200, 'finance history is readable by signed-in users');
    const history = r.json.entries as Array<{
      id: string;
      entryNo: string;
      entryType: string;
      direction: string;
      amountCentavos: number;
      label: string;
      source: string;
      occurredOn: string;
      recordedAt: string;
    }>;
    assert.ok(history.length > 0, 'finance history lists journal cash movements');
    for (const entry of history) {
      assert.ok(
        entry.direction === 'addition' || entry.direction === 'deduction',
        `${entry.entryNo} has a direction`,
      );
      assert.ok(entry.amountCentavos > 0, `${entry.entryNo} has a positive amount`);
      assert.ok(entry.label.length > 0, `${entry.entryNo} has a label`);
      assert.ok(entry.source.length > 0, `${entry.entryNo} has a source`);
      assert.ok(!Number.isNaN(Date.parse(entry.recordedAt)), `${entry.entryNo} has a recorded timestamp`);
      assert.ok(!Number.isNaN(Date.parse(`${entry.occurredOn}T00:00:00Z`)), `${entry.entryNo} has a date`);
    }
    assert.ok(
      history.some((e) => e.entryType === 'opening_balance' && e.direction === 'addition'),
      'opening balance appears as an addition',
    );
    assert.ok(
      history.some((e) => e.label.startsWith('Expense EXP-') && e.direction === 'deduction'),
      'operating expenses appear as deductions',
    );
    assert.ok(
      history.some((e) => e.label.startsWith('Patronage PAT-') && e.direction === 'deduction'),
      'patronage distributions appear as deductions',
    );
    assert.ok(
      history.some(
        (e) =>
          e.label.startsWith(`Patronage batch ${batch.batchNo}`) && e.direction === 'deduction',
      ),
      'patronage batches appear once with their batch label',
    );
    assert.ok(
      history.some((e) => e.label.startsWith('Loan disbursement L-') && e.direction === 'deduction'),
      'loan disbursements appear as deductions',
    );
    assert.ok(
      history.some((e) => e.label.startsWith('Loan payment RCP-') && e.direction === 'addition'),
      'loan payments appear as additions',
    );
    assert.ok(
      history.some((e) => e.label.startsWith('Collectible payment CP-') && e.direction === 'addition'),
      'collectible payments appear as additions',
    );
    r = await call('/api/finance/history');
    assert.equal(r.status, 401, 'finance history requires sign-in');
    ok('finance history lists every cash addition/deduction with source, label and time');

    // ---------- logout ----------
    r = await call('/api/auth/logout', { method: 'POST', cookie });
    assert.equal(r.status, 200);
    r = await call('/api/auth/me', { cookie });
    assert.equal(r.status, 401, 'cookie dead after logout');
    const logoutAudit = await sql.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.logout'`,
    );
    assert.ok(logoutAudit.rows[0].n >= 1, 'logout audited');
    ok('logout destroys the session server-side and audits it');

    // ---------- rate limiting (last: locks the key for 15 min) ----------
    let saw429 = false;
    for (let i = 0; i < 11; i++) {
      const attempt = await call('/api/auth/login', {
        method: 'POST',
        body: { username: 'brute@force.test', password: 'nope' },
      });
      if (attempt.status === 429) {
        saw429 = true;
        break;
      }
      assert.equal(attempt.status, 401);
    }
    assert.ok(saw429, '11th failed attempt gets 429');
    ok('login brute-force attempts are rate-limited (429)');

    console.log(`\nAll ${passed} checks passed.`);
  } finally {
    const { closePool } = await import('../api/_lib/db');
    await closePool().catch(() => {});
    await sql.end().catch(() => {});
    await server.close().catch(() => {});
    await db.stop().catch(() => {});
  }
}

main().catch((err) => {
  console.error('\nSMOKE TEST FAILED:');
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
