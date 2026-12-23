import { createHmac, randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { hash, verify } from '@node-rs/argon2';
import { pool, type Queryable } from './db';
import { forbidden, unauthorized } from './errors';
import type { Role, User } from '../../shared/domain';

const SESSION_COOKIE = 'hf_session';
const SESSION_TTL_DAYS = 14;

// --- password hashing (argon2id) -------------------------------------------

export async function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function passwordMatches(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

// --- session tokens (random token sent to client, HMAC stored in DB) --------

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('SESSION_SECRET must be set to at least 16 characters.');
  }
  return secret;
}

function tokenHash(token: string): string {
  return createHmac('sha256', sessionSecret()).update(token).digest('hex');
}

function readCookie(req: VercelRequest, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function writeSessionCookie(res: VercelResponse, token: string): void {
  const secure = process.env.VERCEL ? '; Secure' : '';
  const maxAge = SESSION_TTL_DAYS * 24 * 60 * 60;
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=${maxAge}`,
  );
}

export function clearSessionCookie(res: VercelResponse): void {
  const secure = process.env.VERCEL ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=0`,
  );
}

interface SessionRow {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

function mapUser(row: SessionRow): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  };
}

/** Look up the signed-in user from the session cookie. Returns null when absent/invalid/expired. */
export async function getSessionUser(req: VercelRequest): Promise<User | null> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;

  const { rows } = await pool.query<SessionRow>(
    `SELECT u.id, u.email, u.display_name, u.role, u.is_active, u.last_login_at, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > now()
        AND u.is_active = true`,
    [tokenHash(token)],
  );
  return rows.length ? mapUser(rows[0]) : null;
}

/** 401 unless a valid session exists. Every endpoint starts with this (or requireRole). */
export async function requireUser(req: VercelRequest): Promise<User> {
  const user = await getSessionUser(req);
  if (!user) throw unauthorized();
  return user;
}

/** 401 when not signed in, 403 when the role is not allowed. Checked server-side on every request. */
export async function requireRole(req: VercelRequest, roles: readonly Role[]): Promise<User> {
  const user = await requireUser(req);
  if (!roles.includes(user.role)) throw forbidden();
  return user;
}

export async function createSession(
  db: Queryable,
  req: VercelRequest,
  user: User,
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const ttlMs = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  const ua = req.headers['user-agent'];
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + ($3 || ' milliseconds')::interval, $4, $5)`,
    [
      tokenHash(token),
      user.id,
      String(ttlMs),
      forwardedIp(req),
      typeof ua === 'string' ? ua.slice(0, 300) : null,
    ],
  );
  return token;
}

export async function destroySession(db: Queryable, req: VercelRequest): Promise<void> {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
  }
}

export function forwardedIp(req: VercelRequest): string | null {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress ?? null;
}

async function ensureUser(
  email: string,
  password: string,
  displayName: string,
): Promise<void> {
  const { rowCount } = await pool.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [
    email,
  ]);
  if (rowCount) return;

  try {
    await pool.query(
      `INSERT INTO users (email, password_hash, display_name, role) VALUES ($1, $2, $3, 'treasurer')`,
      [email.toLowerCase(), await hashPassword(password), displayName],
    );
    console.log(`[auth] seeded account ${email}`);
  } catch (err) {
    // unique violation = another concurrent invocation won the race
    if ((err as { code?: string }).code !== '23505') throw err;
  }
}

/**
 * Keep the env-seeded treasurer account in sync with ADMIN_EMAIL / ADMIN_PASSWORD.
 *
 * If the row already exists (for example from an earlier deploy that used a
 * different password), the stored hash is rotated when it no longer matches.
 * Without this, changing ADMIN_PASSWORD in Vercel would silently keep logging
 * people out with the old credential, because the old code only INSERTed when
 * the email was missing.
 */
async function syncEnvAdmin(email: string, password: string, displayName: string): Promise<void> {
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE lower(email) = lower($1)',
    [email],
  );

  if (rows.length === 0) {
    await pool.query(
      `INSERT INTO users (email, password_hash, display_name, role) VALUES ($1, $2, $3, 'treasurer')`,
      [email.toLowerCase(), await hashPassword(password), displayName],
    );
    console.log(`[auth] seeded admin account ${email}`);
    return;
  }

  if (await passwordMatches(rows[0].password_hash, password)) return;

  await pool.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2', [
    await hashPassword(password),
    rows[0].id,
  ]);
  console.log(`[auth] rotated password for admin account ${email} (matched ADMIN_PASSWORD)`);
}

/**
 * Create the env-seeded admin account on demand (no public sign-up).
 * ADMIN_EMAIL must exist and ADMIN_PASSWORD must be at least 8 characters.
 */
export async function ensureAdminFromEnv(): Promise<void> {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;

  if (email && password && password.length >= 8) {
    await syncEnvAdmin(email, password, process.env.ADMIN_NAME || 'Treasurer Admin');

    // A previous deploy may have created the temporary bootstrap account with the
    // publicly known admin/admin@123 password. Once a real ADMIN_EMAIL is set,
    // disable that leftover so the default credential stops working.
    if (email.toLowerCase() !== 'admin') {
      const { rows } = await pool.query<{ id: string; password_hash: string; is_active: boolean }>(
        "SELECT id, password_hash, is_active FROM users WHERE lower(email) = 'admin'",
      );
      if (
        rows.length > 0 &&
        rows[0].is_active &&
        (await passwordMatches(rows[0].password_hash, 'admin@123'))
      ) {
        await pool.query('UPDATE users SET is_active = false WHERE id = $1', [rows[0].id]);
        console.log('[auth] disabled temporary admin/admin@123 account (ADMIN_EMAIL is configured)');
      }
    }

    return;
  }

  if (email && password) {
    console.error('[auth] ADMIN_PASSWORD must be at least 8 characters.');
  }

  // No usable ADMIN_* configured: temporary bootstrap account so a fresh deploy
  // is never locked out. Set ADMIN_EMAIL/ADMIN_PASSWORD in Vercel and redeploy.
  await ensureUser('admin', 'admin@123', 'Admin');
  console.warn(
    '[auth] using temporary admin/admin@123 — set ADMIN_EMAIL/ADMIN_PASSWORD in Vercel and redeploy.',
  );
}
