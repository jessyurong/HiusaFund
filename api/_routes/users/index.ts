import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, hashPassword, requireRole } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import {
  requireEmail,
  requireLoginIdentifier,
  requireOneOf,
  requireString,
} from '../../_lib/validate';
import { ROLE_VALUES, type Role, type User } from '../../_shared/domain';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UserRow {
  id: string;
  email: string;
  username: string;
  display_name: string;
  role: Role;
  is_active: boolean;
  last_login_at: Date | string | null;
  created_at: Date | string;
  updated_at?: Date | string;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

export function mapAccount(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    lastLoginAt: toIso(row.last_login_at),
    createdAt: toIso(row.created_at) ?? '',
  };
}

export function accountSnapshot(row: UserRow): Record<string, unknown> {
  return {
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
  };
}

export function slugUsername(username: string): string {
  return (
    username
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_.-]/g, '') || 'user'
  );
}

export function requirePassword(value: unknown, field = 'Password'): string {
  if (typeof value !== 'string' || value.length < 8) {
    throw badRequest(`${field} must be at least 8 characters.`);
  }
  if (value.length > 200) throw badRequest(`${field} is too long (max 200 characters).`);
  return value;
}

const ACCOUNT_COLUMNS = `id, email, username, display_name, role, is_active, last_login_at, created_at`;

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'POST');

  if (req.method === 'GET') {
    await listUsers(req, res);
  } else {
    await createUser(req, res);
  }
});

// GET /api/users — super admin only
async function listUsers(req: VercelRequest, res: VercelResponse): Promise<void> {
  await requireRole(req, ['super_admin']);
  const { rows } = await pool.query<UserRow>(
    `SELECT ${ACCOUNT_COLUMNS}
       FROM users
      ORDER BY
        CASE role
          WHEN 'super_admin' THEN 0
          WHEN 'president' THEN 1
          WHEN 'treasurer' THEN 2
          WHEN 'secretary' THEN 3
          ELSE 4
        END,
        display_name ASC,
        created_at ASC`,
  );
  json(res, 200, { users: rows.map(mapAccount) });
}

// POST /api/users — super admin only. Creates a treasurer, secretary, auditor, or super admin.
async function createUser(req: VercelRequest, res: VercelResponse): Promise<void> {
  const actor = await requireRole(req, ['super_admin']);
  const body = readBody(req);

  const username = requireLoginIdentifier(body.username);
  const displayName = requireString(body.displayName, 'Display name', 200);
  const role = requireOneOf(body.role, 'Role', ROLE_VALUES);
  const password = requirePassword(body.password);
  const rawEmail = body.email;
  const email =
    rawEmail === undefined || rawEmail === null || rawEmail === ''
      ? `${slugUsername(username)}@hiusa.local`
      : requireEmail(rawEmail);

  let created: UserRow;
  try {
    created = await withTransaction(async (tx) => {
      const passwordHash = await hashPassword(password);
      const { rows } = await tx.query<UserRow>(
        `INSERT INTO users (email, password_hash, display_name, username, role)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${ACCOUNT_COLUMNS}`,
        [email.toLowerCase(), passwordHash, displayName, username, role],
      );
      const row = rows[0];
      await writeAudit(tx, actor, {
        action: 'user.create',
        entityType: 'user',
        entityId: row.id,
        after: accountSnapshot(row),
        ip: clientIp(req) ?? forwardedIp(req),
      });
      return row;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict('That username or email is already in use.');
    }
    throw err;
  }

  json(res, 201, { user: mapAccount(created) });
}
