import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forwardedIp, hashPassword, requireRole } from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { badRequest, conflict, isUniqueViolation, notFound } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { mapAudit, type AuditRow } from '../../_lib/mappers';
import {
  requireBoolean,
  requireEmail,
  requireLoginIdentifier,
  requireOneOf,
  requireString,
} from '../../_lib/validate';
import { ROLE_VALUES, type Role } from '../../_shared/domain';
import {
  accountSnapshot,
  mapAccount,
  requirePassword,
  slugUsername,
  UUID_RE,
  type UserRow,
} from './index';

interface UserRecordRow extends UserRow {
  password_hash: string;
}

const ACCOUNT_COLUMNS = `id, email, username, display_name, role, is_active, last_login_at, created_at`;

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET', 'PATCH');

  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!UUID_RE.test(id)) throw notFound('Account not found.');

  if (req.method === 'GET') {
    await getUser(req, res, id);
  } else {
    await updateUser(req, res, id);
  }
});

// GET /api/users/:id — super admin only
async function getUser(req: VercelRequest, res: VercelResponse, id: string): Promise<void> {
  await requireRole(req, ['super_admin']);
  const { rows } = await pool.query<UserRow>(
    `SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  if (!rows.length) throw notFound('Account not found.');

  const audit = await pool.query<AuditRow>(
    `SELECT id, actor_user_id, actor_label, action, entity_type, entity_id,
            before, after, ip, created_at
       FROM audit_log
      WHERE entity_type = 'user' AND entity_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 20`,
    [id],
  );
  json(res, 200, { user: mapAccount(rows[0]), audit: audit.rows.map(mapAudit) });
}

// PATCH /api/users/:id — super admin only. Edit profile/role, reset password, activate/deactivate.
async function updateUser(req: VercelRequest, res: VercelResponse, id: string): Promise<void> {
  const actor = await requireRole(req, ['super_admin']);
  const body = readBody(req);

  const usernameInput = 'username' in body ? requireLoginIdentifier(body.username) : undefined;
  const displayNameInput =
    'displayName' in body ? requireString(body.displayName, 'Display name', 200) : undefined;
  const roleInput = 'role' in body ? requireOneOf(body.role, 'Role', ROLE_VALUES) : undefined;
  const isActiveInput =
    'isActive' in body ? requireBoolean(body.isActive, 'Active status') : undefined;
  const passwordInput =
    'password' in body && body.password !== undefined && body.password !== null && body.password !== ''
      ? requirePassword(body.password, 'New password')
      : undefined;
  const emailPresent = 'email' in body;
  const emailInput =
    emailPresent && body.email !== undefined && body.email !== null && body.email !== ''
      ? requireEmail(body.email)
      : undefined;

  const result = await withTransaction(async (tx) => {
    const { rows } = await tx.query<UserRecordRow>(
      `SELECT ${ACCOUNT_COLUMNS}, password_hash FROM users WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!rows.length) throw notFound('Account not found.');
    const current = rows[0];

    const proposedUsername = usernameInput ?? current.username;
    const proposedRole: Role = roleInput ?? current.role;
    const proposedActive = isActiveInput ?? current.is_active;

    if (id === actor.id) {
      if (!proposedActive) throw badRequest('You cannot deactivate your own account.');
      if (proposedRole !== 'super_admin') {
        throw badRequest('You cannot change the role of your own account.');
      }
    }

    const losingSuperAdmin =
      current.role === 'super_admin' &&
      current.is_active &&
      (proposedRole !== 'super_admin' || !proposedActive);
    if (losingSuperAdmin) {
      const { rows: others } = await tx.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
           FROM users
          WHERE role = 'super_admin' AND is_active = true AND id <> $1`,
        [id],
      );
      if ((others[0]?.count ?? 0) === 0) {
        throw badRequest('At least one active super admin account must remain.');
      }
    }

    const sets: string[] = [];
    const params: unknown[] = [];
    const add = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length + 1}`);
    };

    if (usernameInput !== undefined && usernameInput !== current.username) {
      add('username', usernameInput);
    }
    if (displayNameInput !== undefined && displayNameInput !== current.display_name) {
      add('display_name', displayNameInput);
    }
    if (emailInput !== undefined && emailInput.toLowerCase() !== current.email.toLowerCase()) {
      add('email', emailInput.toLowerCase());
    } else if (emailPresent && emailInput === undefined) {
      const derived = `${slugUsername(proposedUsername)}@hiusa.local`;
      if (derived.toLowerCase() !== current.email.toLowerCase()) add('email', derived);
    }
    if (roleInput !== undefined && roleInput !== current.role) {
      add('role', roleInput);
    }
    if (isActiveInput !== undefined && isActiveInput !== current.is_active) {
      add('is_active', isActiveInput);
    }
    const passwordChanged = passwordInput !== undefined;
    if (passwordChanged) {
      add('password_hash', await hashPassword(passwordInput));
    }

    if (sets.length === 0) {
      return { row: current, changed: false, passwordChanged: false };
    }

    sets.push('updated_at = now()');
    let updated: UserRow;
    try {
      const { rows: saved } = await tx.query<UserRow>(
        `UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING ${ACCOUNT_COLUMNS}`,
        [id, ...params],
      );
      updated = saved[0];
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('That username or email is already in use.');
      }
      throw err;
    }

    if (passwordChanged || !proposedActive) {
      await tx.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    }

    const statusChanged = updated.is_active !== current.is_active;
    const action = statusChanged
      ? updated.is_active
        ? 'user.activate'
        : 'user.deactivate'
      : passwordChanged
        ? 'user.reset_password'
        : 'user.update';

    await writeAudit(tx, actor, {
      action,
      entityType: 'user',
      entityId: id,
      before: accountSnapshot(current),
      after: accountSnapshot(updated),
      ip: clientIp(req) ?? forwardedIp(req),
    });

    return { row: updated, changed: true, passwordChanged };
  });

  json(res, 200, {
    user: mapAccount(result.row),
    changed: result.changed,
    passwordReset: result.passwordChanged,
  });
}
