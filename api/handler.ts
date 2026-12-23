import type { VercelRequest, VercelResponse } from '@vercel/node';

import attendanceId from './_routes/attendance/[id]';
import attendanceIndex from './_routes/attendance/index';
import auditIndex from './_routes/audit/index';
import authLogin from './_routes/auth/login';
import authLogout from './_routes/auth/logout';
import authMe from './_routes/auth/me';
import collectiblesIndex from './_routes/collectibles/index';
import collectiblesPay from './_routes/collectibles/pay';
import contributionsIndex from './_routes/contributions/index';
import expensesIndex from './_routes/expenses/index';
import fundOpening from './_routes/fund/opening';
import loansId from './_routes/loans/[id]';
import loansIndex from './_routes/loans/index';
import membersId from './_routes/members/[id]';
import membersIndex from './_routes/members/index';
import patronageIndex from './_routes/patronage/index';
import paymentsId from './_routes/payments/[id]';
import paymentsIndex from './_routes/payments/index';
import reportsExport from './_routes/reports/export';
import reportsIndex from './_routes/reports/index';
import reportsMember from './_routes/reports/member';
import settingsIndex from './_routes/settings/index';

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<void> | void;

function normalizeRoute(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
  if (typeof value === 'string' && value.length > 0) {
    return value.split('/').filter(Boolean).map(decodeSegment);
  }
  return [];
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function routeFromRequest(req: VercelRequest): string[] {
  // Production Vercel rewrites forward the original path as ?route=... .
  const fromQuery = normalizeRoute(req.query.route);
  if (fromQuery.length > 0) return fromQuery;

  const rawUrl = typeof req.url === 'string' ? req.url : '';
  if (rawUrl) {
    try {
      const pathname = new URL(rawUrl, 'http://localhost').pathname;
      const match = /^\/api(?:\/(.*))?$/.exec(pathname);
      if (match) {
        const path = match[1] ?? '';
        if (path.length > 0) {
          return path.split('/').filter(Boolean).map(decodeSegment);
        }
      }
    } catch {
      // fall back to Vercel's parsed query param below
    }
  }
  return normalizeRoute(req.query.route);
}

function send404(res: VercelResponse) {
  res.status(404).setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: 'Not found.' }));
}

// Single serverless entrypoint to stay within Vercel Hobby function limits.
// Dispatches /api/* requests to the existing route handlers.
export default async function router(req: VercelRequest, res: VercelResponse): Promise<void> {
  const parts = routeFromRequest(req);
  const key = parts.join('/');

  // Static routes
  const staticRoutes: Record<string, Handler> = {
    'auth/login': authLogin,
    'auth/logout': authLogout,
    'auth/me': authMe,
    'members': membersIndex,
    'loans': loansIndex,
    'payments': paymentsIndex,
    'contributions': contributionsIndex,
    'expenses': expensesIndex,
    'attendance': attendanceIndex,
    'collectibles': collectiblesIndex,
    'collectibles/pay': collectiblesPay,
    'patronage': patronageIndex,
    'fund/opening': fundOpening,
    'reports': reportsIndex,
    'reports/export': reportsExport,
    'reports/member': reportsMember,
    'audit': auditIndex,
    'settings': settingsIndex,
  };

  const direct = staticRoutes[key];
  if (direct) {
    await direct(req, res);
    return;
  }

  // Dynamic routes: /api/<resource>/:id
  if (parts.length === 2) {
    const [resource, id] = parts;
    const dynamicRoutes: Record<string, Handler> = {
      'members': membersId,
      'loans': loansId,
      'payments': paymentsId,
      'attendance': attendanceId,
    };
    const handler = dynamicRoutes[resource];
    if (handler) {
      // Preserve the param name expected by existing handlers (req.query.id)
      req.query.id = id;
      await handler(req, res);
      return;
    }
  }

  send404(res);
}
