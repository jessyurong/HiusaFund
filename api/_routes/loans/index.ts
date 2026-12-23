import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, requireRole, requireUser } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { nextNo } from '../../_lib/codes';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import {
  FUND_LOCK_KEY,
  extractIdempotencyKey,
  getActiveSettings,
  getAvailableFundsCentavos,
  mapSettings,
  postJournalEntry,
} from '../../_lib/ledger';
import {
  optionalString,
  requireCentavos,
  requireDate,
  requireIntegerInRange,
} from '../../_lib/validate';
import { getMemberAttendanceSummary } from '../../_lib/attendance';
import { manilaToday } from '../../_shared/dates';
import {
  assessSchedulePenalties,
  buildInstallmentSchedule,
  checkLoanEligibility,
  computeFlatInterestCentavos,
  computeLoanBalances,
  type InstallmentState,
} from '../../_shared/finance';
import { formatCentavos } from '../../_shared/money';
import type { Loan } from '../../_shared/domain';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LoanJoinRow {
  id: string;
  loan_no: string;
  member_id: string;
  member_no: string;
  member_name: string;
  principal_centavos: number;
  purpose: string | null;
  term_months: number;
  settings_id: string;
  interest_rate_pct: number;
  interest_centavos: number;
  penalty_rate_pct: number;
  grace_days: number;
  max_loan_at_approval: number;
  outstanding_principal_centavos: number;
  outstanding_interest_centavos: number;
  outstanding_penalty_centavos: number;
  total_paid_centavos: number;
  status: Loan['status'];
  applied_on: string;
  issued_on: string | null;
  maturity_on: string | null;
  void_reason: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ScheduleDbRow {
  loan_id: string;
  installment_no: number;
  due_on: string;
  principal_centavos: number;
  interest_centavos: number;
  penalty_centavos: number;
  paid_principal_centavos: number;
  paid_interest_centavos: number;
  paid_penalty_centavos: number;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await listLoans(req, res);
  } else {
    await createLoan(req, res);
  }
});

// GET /api/loans — list loans with live computed balances and overdue status.
async function listLoans(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireUser(req);

  const today = manilaToday();
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  const memberId = typeof req.query.memberId === 'string' ? req.query.memberId.trim() : '';
  const overdueOnly = req.query.overdue === '1' || req.query.overdue === 'true';

  const params: unknown[] = [];
  const where: string[] = [];

  if (statusFilter && ['active', 'fully_paid', 'pending', 'approved', 'rejected', 'voided'].includes(statusFilter)) {
    params.push(statusFilter);
    where.push(`l.status = $${params.length}`);
  }
  if (memberId) {
    if (!UUID_RE.test(memberId)) {
      const availableFundsCentavos = await getAvailableFundsCentavos(pool);
      const activeSettings = await getActiveSettings(pool, today);
      json(res, 200, {
        loans: [],
        summary: {
          availableFundsCentavos,
          totalOutstandingCentavos: 0,
          activeCount: 0,
          overdueCount: 0,
        },
        settings: activeSettings ? mapSettings(activeSettings) : null,
      });
      return;
    }
    params.push(memberId);
    where.push(`l.member_id = $${params.length}`);
  }
  if (search) {
    const escaped = search.replace(/[\\%_]/g, '\\$&');
    params.push(`%${escaped}%`);
    const p = `$${params.length}`;
    where.push(
      `(l.loan_no ILIKE ${p} ESCAPE '\\' OR m.full_name ILIKE ${p} ESCAPE '\\' OR m.member_no ILIKE ${p} ESCAPE '\\')`,
    );
  }

  const { rows } = await pool.query<LoanJoinRow>(
    `SELECT l.*, m.member_no, m.full_name AS member_name,
            s.penalty_rate_pct, s.grace_days
       FROM loans l
       JOIN members m ON m.id = l.member_id
       JOIN settings s ON s.id = l.settings_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY l.created_at DESC, l.loan_no DESC
      LIMIT 200`,
    params,
  );

  const loanIds = rows.map((r) => r.id);
  const schedulesByLoan = new Map<string, InstallmentState[]>();
  if (loanIds.length > 0) {
    const schedRes = await pool.query<ScheduleDbRow>(
      `SELECT loan_id, installment_no, due_on, principal_centavos, interest_centavos,
              penalty_centavos, paid_principal_centavos, paid_interest_centavos, paid_penalty_centavos
         FROM loan_schedule
        WHERE loan_id = ANY($1::uuid[])
        ORDER BY loan_id, installment_no ASC`,
      [loanIds],
    );
    for (const s of schedRes.rows) {
      const list = schedulesByLoan.get(s.loan_id) ?? [];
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
      schedulesByLoan.set(s.loan_id, list);
    }
  }

  let loans: Loan[] = rows.map((r) => {
    const sched = schedulesByLoan.get(r.id) ?? [];
    const graceDays = Number(r.grace_days);
    const assessed = assessSchedulePenalties(sched, today, graceDays, Number(r.penalty_rate_pct));
    const bal = computeLoanBalances(assessed, today, graceDays);
    const activeBalance = r.status === 'active';
    return {
      id: r.id,
      loanNo: r.loan_no,
      memberId: r.member_id,
      memberNo: r.member_no,
      memberName: r.member_name,
      principalCentavos: Number(r.principal_centavos),
      purpose: r.purpose,
      termMonths: r.term_months,
      settingsId: r.settings_id,
      interestRatePct: Number(r.interest_rate_pct),
      interestCentavos: Number(r.interest_centavos),
      penaltyRatePct: Number(r.penalty_rate_pct),
      graceDays: Number(r.grace_days),
      maxLoanAtApproval: Number(r.max_loan_at_approval),
      outstandingPrincipalCentavos: bal.outstandingPrincipalCentavos,
      outstandingInterestCentavos: bal.outstandingInterestCentavos,
      outstandingPenaltyCentavos: bal.outstandingPenaltyCentavos,
      totalOutstandingCentavos: bal.totalOutstandingCentavos,
      totalPaidCentavos: bal.totalPaidCentavos,
      isOverdue: activeBalance && bal.isOverdue,
      overdueCount: activeBalance ? bal.overdueCount : 0,
      nextDueOn: activeBalance ? bal.nextDueOn : null,
      nextDueCentavos: activeBalance ? bal.nextDueCentavos : 0,
      status: r.status,
      appliedOn: r.applied_on,
      issuedOn: r.issued_on,
      maturityOn: r.maturity_on,
      voidReason: r.void_reason,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    };
  });

  if (overdueOnly) {
    loans = loans.filter((l) => l.isOverdue);
  }

  // Summary reflects the full fund (independent of search filter).
  const availableFundsCentavos = await getAvailableFundsCentavos(pool);
  const allActiveRes = await pool.query<LoanJoinRow>(
    `SELECT l.*, '' AS member_no, '' AS member_name, s.penalty_rate_pct, s.grace_days
       FROM loans l
       JOIN settings s ON s.id = l.settings_id
      WHERE l.status = 'active'`,
  );
  const activeIds = allActiveRes.rows.map((r) => r.id);
  const allSchedMap = new Map<string, InstallmentState[]>();
  if (activeIds.length > 0) {
    const resAll = await pool.query<ScheduleDbRow>(
      `SELECT loan_id, installment_no, due_on, principal_centavos, interest_centavos,
              penalty_centavos, paid_principal_centavos, paid_interest_centavos, paid_penalty_centavos
         FROM loan_schedule
        WHERE loan_id = ANY($1::uuid[])`,
      [activeIds],
    );
    for (const s of resAll.rows) {
      const list = allSchedMap.get(s.loan_id) ?? [];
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
      allSchedMap.set(s.loan_id, list);
    }
  }

  let totalOutstandingCentavos = 0;
  let overdueCount = 0;
  for (const r of allActiveRes.rows) {
    const graceDays = Number(r.grace_days);
    const assessed = assessSchedulePenalties(
      allSchedMap.get(r.id) ?? [],
      today,
      graceDays,
      Number(r.penalty_rate_pct),
    );
    const bal = computeLoanBalances(assessed, today, graceDays);
    totalOutstandingCentavos += bal.totalOutstandingCentavos;
    if (bal.isOverdue) overdueCount += 1;
  }

  const activeSettings = await getActiveSettings(pool, today);
  json(res, 200, {
    loans,
    summary: {
      availableFundsCentavos,
      totalOutstandingCentavos,
      activeCount: allActiveRes.rows.length,
      overdueCount,
    },
    settings: activeSettings ? mapSettings(activeSettings) : null,
  });
}

// POST /api/loans — treasurer only. Disburses loan, snapshots settings, builds schedule & journal.
async function createLoan(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['treasurer', 'super_admin']);
  const body = readBody(req);

  const memberId = typeof body.memberId === 'string' ? body.memberId.trim() : '';
  if (!UUID_RE.test(memberId)) throw badRequest('Select a valid member.');

  const principalCentavos = requireCentavos(body.principalPesos ?? body.principal, 'Loan amount');
  const termMonths = requireIntegerInRange(body.termMonths, 'Term', 1, 60);
  const issuedOn = requireDate(body.issuedOn, 'Date issued', manilaToday());
  const purpose = optionalString(body.purpose, 'Purpose', 300);
  const idempotencyKey = extractIdempotencyKey(
    req.headers['idempotency-key'],
    body.idempotencyKey,
  );

  let created: { loan: Loan; availableFundsCentavos: number };
  try {
    created = await withTransaction(async (tx) => {
      // Serialize fund-balance checks so concurrent loans cannot overdraw cash on hand.
      await tx.query('SELECT pg_advisory_xact_lock($1)', [FUND_LOCK_KEY]);

    if (idempotencyKey) {
      const dup = await tx.query('SELECT 1 FROM loans WHERE idempotency_key = $1', [idempotencyKey]);
      if (dup.rowCount) {
        throw conflict('Duplicate submission detected. This loan was already recorded.');
      }
    }

    const memberRes = await tx.query<{
      id: string;
      member_no: string;
      full_name: string;
      status: string;
    }>('SELECT id, member_no, full_name, status FROM members WHERE id = $1', [memberId]);
    if (!memberRes.rows.length) throw notFound('Member not found.');
    const member = memberRes.rows[0];
    if (member.status !== 'active') {
      throw badRequest('Cannot issue a loan to an inactive member.');
    }

    const settings = await getActiveSettings(tx, issuedOn);
    if (!settings) {
      throw badRequest('Loan settings are not configured yet.');
    }

    // Attendance eligibility always uses today's rules and today's meeting window,
    // so backdating issuedOn cannot bypass the requirement.
    const today = manilaToday();
    const attendanceSettings = (await getActiveSettings(tx, today)) ?? settings;
    const attendance = await getMemberAttendanceSummary(
      tx,
      memberId,
      today,
      attendanceSettings,
    );
    if (!attendance.eligible) {
      if (attendance.newMemberRequirement) {
        throw badRequest(
          `New members must attend at least ${attendance.newMemberRequirement.requiredCount} meetings before borrowing: ${member.full_name} attended ${attendance.newMemberRequirement.qualifyingCount}.`,
        );
      }
      throw badRequest(
        `Attendance requirement not met: ${member.full_name} attended ${attendance.qualifyingCount} of the last ${attendance.windowSize} meetings (needs at least ${attendance.requiredCount}).`,
      );
    }

    const maxLoanCentavos = Number(settings.max_loan_centavos);
    const availableFundsCentavos = await getAvailableFundsCentavos(tx);
    const eligibility = checkLoanEligibility({
      principalCentavos,
      maxLoanCentavos,
      availableFundsCentavos,
    });
    if (!eligibility.ok) {
      if (eligibility.code === 'EXCEEDS_MAX') {
        throw badRequest(
          `Loan amount exceeds the maximum allowed loan of ${formatCentavos(maxLoanCentavos)}.`,
        );
      }
      if (eligibility.code === 'INSUFFICIENT_FUNDS') {
        throw badRequest(
          `Insufficient available funds (${formatCentavos(availableFundsCentavos)} available).`,
        );
      }
      throw badRequest(eligibility.message);
    }

    const interestRatePct = Number(settings.interest_rate_pct);
    const interestCentavos = computeFlatInterestCentavos(principalCentavos, interestRatePct);
    const schedule = buildInstallmentSchedule({
      principalCentavos,
      interestCentavos,
      termMonths,
      issuedOn,
    });
    const maturityOn = schedule[schedule.length - 1].dueOn;
    const loanNo = await nextNo(tx, 'loan_no_seq', 'L');

    const { rows } = await tx.query<LoanJoinRow>(
      `INSERT INTO loans (
         loan_no, member_id, principal_centavos, purpose, term_months,
         settings_id, interest_rate_pct, interest_centavos, max_loan_at_approval,
         outstanding_principal_centavos, outstanding_interest_centavos,
         outstanding_penalty_centavos, total_paid_centavos,
         status, applied_on, issued_on, maturity_on,
         approved_by, approved_at, idempotency_key
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $3, $8, 0, 0, 'active', $10, $10, $11, $12, now(), $13)
       RETURNING *, $14::text AS member_no, $15::text AS member_name,
                 $16::numeric AS penalty_rate_pct, $17::int AS grace_days`,
      [
        loanNo,
        memberId,
        principalCentavos,
        purpose,
        termMonths,
        settings.id,
        interestRatePct,
        interestCentavos,
        maxLoanCentavos,
        issuedOn,
        maturityOn,
        actor.id,
        idempotencyKey,
        member.member_no,
        member.full_name,
        Number(settings.penalty_rate_pct),
        Number(settings.grace_days),
      ],
    );
    const loanRow = rows[0];

    for (const item of schedule) {
      await tx.query(
        `INSERT INTO loan_schedule (
           loan_id, installment_no, due_on, principal_centavos, interest_centavos
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [loanRow.id, item.installmentNo, item.dueOn, item.principalCentavos, item.interestCentavos],
      );
    }

    await postJournalEntry(tx, {
      entryType: 'loan_disbursement',
      occurredOn: issuedOn,
      memo: `Loan ${loanNo} disbursed to ${member.full_name}`,
      referenceType: 'loan',
      referenceId: loanRow.id,
      createdBy: actor.id,
      lines: [
        { account: 'LOANS_RECEIVABLE', debitCentavos: principalCentavos, creditCentavos: 0 },
        { account: 'CASH_ON_HAND', debitCentavos: 0, creditCentavos: principalCentavos },
      ],
    });

    await writeAudit(tx, actor, {
      action: 'loan.create',
      entityType: 'loan',
      entityId: loanRow.id,
      after: {
        loanNo,
        memberNo: member.member_no,
        memberName: member.full_name,
        principalCentavos,
        interestRatePct,
        interestCentavos,
        termMonths,
        issuedOn,
        maturityOn,
        purpose,
        attendance: {
          qualifyingCount: attendance.qualifyingCount,
          requiredCount: attendance.requiredCount,
          windowSize: attendance.windowSize,
          presentCount: attendance.presentCount,
          lateCount: attendance.lateCount,
          excusedCount: attendance.excusedCount,
          absentCount: attendance.absentCount,
          lateCounts: attendance.lateCounts,
          excusedCounts: attendance.excusedCounts,
        },
      },
      ip: clientIp(req) ?? forwardedIp(req),
    });

    const bal = computeLoanBalances(
      schedule.map((s) => ({
        installmentNo: s.installmentNo,
        dueOn: s.dueOn,
        principalCentavos: s.principalCentavos,
        interestCentavos: s.interestCentavos,
        penaltyCentavos: 0,
        paidPrincipalCentavos: 0,
        paidInterestCentavos: 0,
        paidPenaltyCentavos: 0,
      })),
      today,
      Number(settings.grace_days),
    );

    const loan: Loan = {
      id: loanRow.id,
      loanNo: loanRow.loan_no,
      memberId: loanRow.member_id,
      memberNo: loanRow.member_no,
      memberName: loanRow.member_name,
      principalCentavos: Number(loanRow.principal_centavos),
      purpose: loanRow.purpose,
      termMonths: loanRow.term_months,
      settingsId: loanRow.settings_id,
      interestRatePct: Number(loanRow.interest_rate_pct),
      interestCentavos: Number(loanRow.interest_centavos),
      penaltyRatePct: Number(settings.penalty_rate_pct),
      graceDays: Number(settings.grace_days),
      maxLoanAtApproval: Number(loanRow.max_loan_at_approval),
      outstandingPrincipalCentavos: bal.outstandingPrincipalCentavos,
      outstandingInterestCentavos: bal.outstandingInterestCentavos,
      outstandingPenaltyCentavos: bal.outstandingPenaltyCentavos,
      totalOutstandingCentavos: bal.totalOutstandingCentavos,
      totalPaidCentavos: bal.totalPaidCentavos,
      isOverdue: bal.isOverdue,
      overdueCount: bal.overdueCount,
      nextDueOn: bal.nextDueOn,
      nextDueCentavos: bal.nextDueCentavos,
      status: loanRow.status,
      appliedOn: loanRow.applied_on,
      issuedOn: loanRow.issued_on,
      maturityOn: loanRow.maturity_on,
      voidReason: loanRow.void_reason,
      createdAt: toIso(loanRow.created_at),
      updatedAt: toIso(loanRow.updated_at),
    };

    const newAvailableFunds = await getAvailableFundsCentavos(tx);
    return { loan, availableFundsCentavos: newAvailableFunds };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'idempotency')) {
      throw conflict('Duplicate submission detected. This loan was already recorded.');
    }
    throw err;
  }

  json(res, 201, created);
}
