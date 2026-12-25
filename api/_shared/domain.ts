// Domain types shared by api/ (server) and src/ (browser).
// Keep this file free of runtime dependencies — it is imported by both builds.

import type { IncomeCategory } from './accounts';

export type Role = 'treasurer' | 'secretary' | 'president' | 'auditor' | 'super_admin';

export const ROLE_VALUES: readonly Role[] = [
  'treasurer',
  'secretary',
  'president',
  'auditor',
  'super_admin',
];

export const FINANCE_ROLES: readonly Role[] = ['treasurer', 'super_admin'];
export const MEMBER_ROLES: readonly Role[] = ['treasurer', 'secretary', 'super_admin'];
export const ATTENDANCE_ROLES: readonly Role[] = ['treasurer', 'secretary', 'super_admin'];
export const SETTINGS_ROLES: readonly Role[] = ['treasurer', 'super_admin'];
export const USER_ADMIN_ROLES: readonly Role[] = ['super_admin'];
export const LOAN_REQUEST_CREATE_ROLES: readonly Role[] = ['treasurer', 'secretary', 'president'];
export const LOAN_REQUEST_REVIEW_ROLES: readonly Role[] = ['president', 'super_admin'];
export const LOAN_REQUEST_ACCESS_ROLES: readonly Role[] = [
  'treasurer',
  'secretary',
  'president',
  'super_admin',
];

/** Roles allowed to write financial records (income, expenses, loans, payments, settings). */
export function canManageFinances(role: Role | null | undefined): boolean {
  return role === 'treasurer' || role === 'super_admin';
}

/** Roles allowed to add/edit/deactivate members. */
export function canManageMembers(role: Role | null | undefined): boolean {
  return role === 'treasurer' || role === 'secretary' || role === 'super_admin';
}

/** Roles allowed to record meetings and attendance. */
export function canManageAttendance(role: Role | null | undefined): boolean {
  return role === 'treasurer' || role === 'secretary' || role === 'super_admin';
}

/** Roles allowed to change fund/settings versions. */
export function canManageSettings(role: Role | null | undefined): boolean {
  return role === 'treasurer' || role === 'super_admin';
}

/** Roles allowed to create and manage staff accounts. */
export function canManageUsers(role: Role | null | undefined): boolean {
  return role === 'super_admin';
}

/** Backwards-compatible alias for financial write access. */
export function canManage(role: Role | null | undefined): boolean {
  return canManageFinances(role);
}

export type LoanRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'FULFILLED';

export const LOAN_REQUEST_STATUS_VALUES: readonly LoanRequestStatus[] = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'FULFILLED',
];

export interface LoanRequest {
  id: string;
  requestNo: string;
  requesterId: string;
  requesterName: string;
  requesterRole: Role;
  memberId: string;
  memberNo: string;
  memberName: string;
  loanAmountCentavos: number;
  termMonths: number;
  purpose: string;
  remarks: string | null;
  requestDate: string; // YYYY-MM-DD (Asia/Manila)
  status: LoanRequestStatus;
  approverId: string | null;
  approverName: string | null;
  approvedOn: string | null; // YYYY-MM-DD (Asia/Manila)
  approvedAt: string | null; // ISO timestamp
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
  loanId?: string | null;
  loanNo?: string | null;
}

/** Treasurer, secretary, and president may file loan requests for members. */
export function canCreateLoanRequest(role: Role | null | undefined): boolean {
  return role === 'treasurer' || role === 'secretary' || role === 'president';
}

/** President and super admin can review, approve, or reject loan requests. */
export function canReviewLoanRequests(role: Role | null | undefined): boolean {
  return role === 'president' || role === 'super_admin';
}

/** Roles that can open the Loan Requests workspace. */
export function canAccessLoanRequests(role: Role | null | undefined): boolean {
  return (
    role === 'treasurer' || role === 'secretary' || role === 'president' || role === 'super_admin'
  );
}

/**
 * Whether an actor may review/decide a loan request.
 * No self-approval; president requests require super admin approval.
 */
export function canDecideLoanRequest(
  actor: { id: string; role: Role },
  request: { requesterId: string; requesterRole: Role },
): boolean {
  if (actor.id === request.requesterId) return false;
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'president') return request.requesterRole !== 'president';
  return false;
}

export const LOAN_ISSUER_ROLES = ['treasurer', 'secretary'] as const;

export function canIssueLoan(role: string): boolean {
  return LOAN_ISSUER_ROLES.includes(role as (typeof LOAN_ISSUER_ROLES)[number]);
}

export interface User {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role: Role;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export type MemberStatus = 'active' | 'inactive';

export type AttendanceStatus = 'present' | 'late' | 'absent' | 'excused';

export interface AttendanceRules {
  requiredCount: number;
  windowSize: number;
  lateCounts: boolean;
  excusedCounts: boolean;
}

export interface AttendanceSummary {
  eligible: boolean;
  qualifyingCount: number;
  requiredCount: number;
  windowSize: number;
  meetingsConsidered: number;
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
  lateCounts: boolean;
  excusedCounts: boolean;
  newMemberRequirement?: {
    requiredCount: number;
    qualifyingCount: number;
    meetingsConsidered: number;
    eligible: boolean;
  };
}

export interface Member {
  id: string;
  memberNo: string;
  fullName: string;
  phone: string | null;
  address: string | null;
  status: MemberStatus;
  joinedOn: string; // YYYY-MM-DD (Asia/Manila)
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  attendance?: AttendanceSummary;
}

export interface MeetingAttendanceRecord {
  id?: string;
  memberId: string;
  memberNo?: string;
  memberName?: string;
  status: AttendanceStatus;
  note: string | null;
}

export interface Meeting {
  id: string;
  meetingDate: string; // YYYY-MM-DD (Asia/Manila)
  title: string;
  notes: string | null;
  records: MeetingAttendanceRecord[];
  presentCount: number;
  lateCount: number;
  absentCount: number;
  excusedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemberAttendanceHistoryItem {
  meetingId: string;
  meetingDate: string;
  title: string;
  status: AttendanceStatus | null;
}

export type PaymentMethod = 'cash' | 'gcash' | 'bank';

export interface Settings {
  id: string;
  effectiveFrom: string; // YYYY-MM-DD
  interestRatePct: number;
  penaltyRatePct: number;
  graceDays: number;
  maxLoanCentavos: number;
  attendanceRequiredCount: number;
  attendanceWindowSize: number;
  countLateAsPresent: boolean;
  countExcusedAsPresent: boolean;
  membershipFeeCentavos: number;
  monthlyDuesCentavos: number;
  monthlyDuesDueDay: number;
  absencePenaltyCentavos: number;
  newMemberRequiredMeetings: number;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
}

export type LoanStatus = 'pending' | 'approved' | 'active' | 'fully_paid' | 'rejected' | 'voided';

export interface Loan {
  id: string;
  loanNo: string;
  memberId: string;
  memberNo?: string;
  memberName?: string;
  principalCentavos: number;
  purpose: string | null;
  termMonths: number;
  settingsId: string;
  interestRatePct: number;
  interestCentavos: number;
  penaltyRatePct?: number;
  graceDays?: number;
  maxLoanAtApproval: number;
  outstandingPrincipalCentavos: number;
  outstandingInterestCentavos: number;
  outstandingPenaltyCentavos: number;
  totalOutstandingCentavos?: number;
  totalPaidCentavos: number;
  isOverdue?: boolean;
  overdueCount?: number;
  nextDueOn?: string | null;
  nextDueCentavos?: number;
  status: LoanStatus;
  appliedOn: string;
  issuedOn: string | null;
  maturityOn: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
  loanRequestId?: string | null;
  loanRequestNo?: string | null;
  issuedById?: string | null;
  issuedByName?: string | null;
  issuedAt?: string | null;
  exceptionReason?: string | null;
}

export interface LoanScheduleItem {
  id: string;
  loanId: string;
  installmentNo: number;
  dueOn: string;
  principalCentavos: number;
  interestCentavos: number;
  penaltyCentavos: number;
  paidPrincipalCentavos: number;
  paidInterestCentavos: number;
  paidPenaltyCentavos: number;
  totalDueCentavos: number;
  totalPaidCentavos: number;
  remainingPrincipalCentavos: number;
  remainingInterestCentavos: number;
  remainingPenaltyCentavos: number;
  remainingCentavos: number;
  status: 'paid' | 'partial' | 'upcoming' | 'overdue';
  isOverdue: boolean;
  overdueDays: number;
  overdueMonths: number;
  settledAt: string | null;
}

export interface Payment {
  id: string;
  paymentNo: string;
  loanId: string;
  loanNo?: string;
  memberId: string;
  memberNo?: string;
  memberName?: string;
  amountCentavos: number;
  receivedOn: string;
  method: PaymentMethod;
  reference: string | null;
  allocation: { principal: number; interest: number; penalty: number };
  journalEntryId: string;
  receivedBy: string;
  receivedByName?: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface PaymentReceipt extends Payment {
  loanNo: string;
  memberNo: string;
  memberName: string;
  receivedByName: string;
  loanPrincipalCentavos: number;
  loanInterestCentavos: number;
  loanTotalPaidAfterCentavos: number;
  loanRemainingBalanceAfterCentavos: number;
  loanStatus: LoanStatus;
}

export interface Contribution {
  id: string;
  contributionNo: string;
  memberId: string | null;
  memberNo?: string | null;
  memberName?: string | null;
  category: IncomeCategory;
  payerName: string | null;
  note: string | null;
  amountCentavos: number;
  receivedOn: string;
  method: PaymentMethod;
  reference: string | null;
  journalEntryId: string;
  receivedBy: string;
  receivedByName?: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  actorUserId: string | null;
  actorLabel: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

export type CollectibleStatus = 'open' | 'partial' | 'paid';

export interface Expense {
  id: string;
  expenseNo: string;
  category: string;
  description: string;
  amountCentavos: number;
  paidOn: string;
  method: PaymentMethod;
  payee: string | null;
  reference: string | null;
  note: string | null;
  journalEntryId: string;
  recordedBy: string;
  recordedByName?: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export type PatronageSource = 'manual' | 'loan_completion' | 'batch';
export type PatronageBasis = 'interest_paid';

export interface PatronageDistribution {
  id: string;
  distributionNo: string;
  memberId: string;
  memberNo?: string;
  memberName?: string;
  loanId: string | null;
  loanNo?: string | null;
  source: PatronageSource;
  amountCentavos: number;
  distributedOn: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  patronageRatePct: number | null;
  interestBaseCentavos: number | null;
  onTime: boolean | null;
  batchId: string | null;
  batchNo: string | null;
  batchPeriodStart: string | null;
  batchPeriodEnd: string | null;
  basisCentavos: number | null;
  journalEntryId: string;
  distributedBy: string;
  distributedByName?: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface PatronageBatch {
  id: string;
  batchNo: string;
  periodStart: string;
  periodEnd: string;
  poolCentavos: number;
  basis: PatronageBasis;
  totalBasisCentavos: number;
  distributedOn: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  journalEntryId: string;
  distributionCount: number;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
}

export interface PatronageBatchPreviewRow {
  memberId: string;
  memberNo: string;
  memberName: string;
  basisCentavos: number;
  amountCentavos: number;
}

export interface PatronageBatchPreview {
  periodStart: string;
  periodEnd: string;
  poolCentavos: number;
  totalBasisCentavos: number;
  rows: PatronageBatchPreviewRow[];
  availableCashCentavos: number;
  surplusBeforePatronageCentavos: number;
  overlappingBatchNo: string | null;
}

export type CollectibleSource = 'manual' | 'membership_fee' | 'monthly_dues' | 'absence_penalty';

export interface Collectible {
  id: string;
  collectibleNo: string;
  memberId: string;
  memberNo?: string;
  memberName?: string;
  category: IncomeCategory;
  description: string;
  amountCentavos: number;
  paidCentavos: number;
  balanceCentavos: number;
  status: CollectibleStatus;
  chargedOn: string;
  source?: CollectibleSource;
  periodMonth?: string | null;
  journalEntryId: string;
  createdBy: string;
  createdByName?: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface CollectiblePayment {
  id: string;
  paymentNo: string;
  collectibleId: string;
  collectibleNo?: string;
  memberNo?: string;
  memberName?: string;
  amountCentavos: number;
  receivedOn: string;
  method: PaymentMethod;
  reference: string | null;
  journalEntryId: string;
  receivedBy: string;
  receivedByName?: string;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface OpeningBalance {
  id: string;
  entryNo: string;
  occurredOn: string;
  cashCentavos: number;
  collectiblesCentavos: number;
  totalCentavos: number;
  note: string | null;
  createdBy: string | null;
  createdByName?: string | null;
  createdAt: string;
}

export interface FinanceHistoryEntry {
  id: string;
  entryNo: string;
  direction: 'addition' | 'deduction';
  amountCentavos: number;
  label: string;
  source: string;
  detail: string | null;
  method: PaymentMethod | null;
  reference: string | null;
  note: string | null;
  occurredOn: string;
  recordedAt: string;
  recordedBy: string;
  entryType: string;
}

export interface ApiErrorBody {
  error: string;
  details?: string;
}
