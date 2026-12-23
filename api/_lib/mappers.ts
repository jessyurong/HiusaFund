import type { AuditEntry, Member } from '../../shared/domain';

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
