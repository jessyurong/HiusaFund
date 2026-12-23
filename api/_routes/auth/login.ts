import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  ensureAdminFromEnv,
  createSession,
  passwordMatches,
  forwardedIp,
  writeSessionCookie,
} from '../../_lib/auth';
import { withTransaction, pool } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { badRequest, unauthorized } from '../../_lib/errors';
import { clientIp, handler, json, readBody, requireMethod } from '../../_lib/http';
import { rateLimit, rateLimitReset } from '../../_lib/ratelimit';
import { requireLoginIdentifier } from '../../_lib/validate';
import type { User } from '../../../shared/domain';

interface Row {
  id: string;
  email: string;
  username: string;
  password_hash: string;
  display_name: string;
  role: User['role'];
  is_active: boolean;
  created_at: Date | string;
}

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'POST');

  const body = readBody(req);
  const identifier = requireLoginIdentifier(body.username ?? body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) throw badRequest('Password is required.');
  if (password.length > 200) throw badRequest('Password is too long.');

  const ip = forwardedIp(req);
  const limitKey = `login:${ip ?? 'unknown'}:${identifier}`;
  rateLimit(limitKey);

  // No public sign-up: the first account is created from env vars on demand.
  await ensureAdminFromEnv();

  const { rows } = await pool.query<Row>(
    `SELECT id, email, username, password_hash, display_name, role, is_active, created_at
       FROM users
      WHERE lower(username) = lower($1) OR lower(email) = lower($1)
      ORDER BY (lower(username) = lower($1)) DESC
      LIMIT 1`,
    [identifier],
  );
  const row = rows[0];
  const valid =
    !!row && row.is_active && (await passwordMatches(row.password_hash, password));

  if (!valid) {
    await writeAudit(
      pool,
      null,
      {
        action: 'auth.login_failed',
        entityType: 'user',
        entityId: row?.id ?? null,
        after: { identifier: identifier },
        ip: clientIp(req),
      },
    );
    throw unauthorized('Invalid email or password.');
  }

  rateLimitReset(limitKey);

  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  const user: User = {
    id: row.id,
    email: row.email,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    lastLoginAt: null,
    createdAt,
  };

  // Session + last-login + audit land together in one transaction.
  const token = await withTransaction(async (tx) => {
    await tx.query('UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1', [
      user.id,
    ]);
    const sessionToken = await createSession(tx, req, user);
    await writeAudit(
      tx,
      user,
      { action: 'auth.login', entityType: 'user', entityId: user.id, ip: clientIp(req) },
    );
    return sessionToken;
  });

  writeSessionCookie(res, token);

  json(res, 200, {
    user: {
      ...user,
      lastLoginAt: new Date().toISOString(),
    },
  });
});
