import type { Queryable } from './db';

export interface Actor {
  id: string;
  email: string;
  displayName: string;
}

export interface AuditInput {
  action: string; // e.g. 'member.create', 'auth.login'
  entityType: string; // e.g. 'member', 'user'
  entityId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip?: string | null;
}

/**
 * Write an audit row. MUST be called with the same client/transaction as the
 * change it records, so the log can never drift from the data.
 */
export async function writeAudit(
  db: Queryable,
  actor: Actor | null,
  input: AuditInput,
): Promise<void> {
  const actorLabel = actor ? `${actor.displayName} <${actor.email}>` : null;
  await db.query(
    `INSERT INTO audit_log (actor_user_id, actor_label, action, entity_type, entity_id, before, after, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      actor?.id ?? null,
      actorLabel,
      input.action,
      input.entityType,
      input.entityId ?? null,
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      input.ip ?? null,
    ],
  );
}
