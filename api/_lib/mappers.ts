import type {
  AuditEntry,
  LoanRequest,
  LoanRequestStatus,
  Member,
  Role,
} from '../_shared/domain';

export interface MemberRow {
  id: string;
  member_no: string;
  full_name: string;
  phone: string | null;
  address: string | null;
  status: Member['status'];
  joined_on: string; // YYYY-MM-DD (raw string — see DATE parser in db.ts)
  notes: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function mapMember(row: MemberRow): Member {
  return {
    id: row.id,
    memberNo: row.member_no,
    fullName: row.full_name,
    phone: row.phone,
    address: row.address,
    status: row.status,
    joinedOn: row.joined_on,
    notes: row.notes,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/** Snapshot of member fields for audit before/after — plain JSON only. */
export function memberSnapshot(row: MemberRow): Record<string, unknown> {
  return {
    memberNo: row.member_no,
    fullName: row.full_name,
    phone: row.phone,
    address: row.address,
    status: row.status,
    joinedOn: row.joined_on,
    notes: row.notes,
  };
}

export interface LoanRequestRow {
  id: string;
  request_no: string;
  requester_user_id: string;
  requester_name: string;
  requester_role: Role;
  member_id: string;
  member_no: string;
  member_name: string;
  loan_amount_centavos: number;
  term_months: number;
  purpose: string;
  remarks: string | null;
  request_date: string;
  status: LoanRequestStatus;
  approver_user_id: string | null;
  approver_name: string | null;
  approved_on: string | null;
  approved_at: Date | string | null;
  rejection_reason: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  loan_id?: string | null;
  loan_no?: string | null;
}

function toIsoOrNull(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : value;
}

export function mapLoanRequest(row: LoanRequestRow): LoanRequest {
  return {
    id: row.id,
    requestNo: row.request_no,
    requesterId: row.requester_user_id,
    requesterName: row.requester_name,
    requesterRole: row.requester_role,
    memberId: row.member_id,
    memberNo: row.member_no,
    memberName: row.member_name,
    loanAmountCentavos: Number(row.loan_amount_centavos),
    termMonths: row.term_months,
    purpose: row.purpose,
    remarks: row.remarks,
    requestDate: row.request_date,
    status: row.status,
    approverId: row.approver_user_id,
    approverName: row.approver_name,
    approvedOn: row.approved_on,
    approvedAt: toIsoOrNull(row.approved_at),
    rejectionReason: row.rejection_reason,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    loanId: row.loan_id ?? null,
    loanNo: row.loan_no ?? null,
  };
}

/** Snapshot of loan request fields for audit before/after — plain JSON only. */
export function loanRequestSnapshot(row: LoanRequestRow): Record<string, unknown> {
  return {
    requestNo: row.request_no,
    requesterId: row.requester_user_id,
    requesterName: row.requester_name,
    memberId: row.member_id,
    memberNo: row.member_no,
    memberName: row.member_name,
    loanAmountCentavos: Number(row.loan_amount_centavos),
    termMonths: row.term_months,
    purpose: row.purpose,
    remarks: row.remarks,
    requestDate: row.request_date,
    status: row.status,
    approverId: row.approver_user_id,
    approvedOn: row.approved_on,
    approvedAt: toIsoOrNull(row.approved_at),
    rejectionReason: row.rejection_reason,
  };
}

export interface AuditRow {
  id: string;
  actor_user_id: string | null;
  actor_label: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  created_at: Date | string;
}

export function mapAudit(row: AuditRow): AuditEntry {
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    actorLabel: row.actor_label,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    before: row.before,
    after: row.after,
    ip: row.ip,
    createdAt: toIso(row.created_at),
  };
}
