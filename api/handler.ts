import type { VercelRequest, VercelResponse } from '@vercel/node';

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

async function loadHandler(loader: () => Promise<unknown>): Promise<Handler> {
  const mod = (await loader()) as { default?: Handler; handler?: Handler } | Handler;
  const candidate =
    typeof mod === 'function' ? mod : (mod as { default?: Handler }).default ?? (mod as { handler?: Handler }).handler;
  if (typeof candidate !== 'function') throw new Error('Route module did not export a handler.');
  return candidate;
}

// Lazy imports keep module-load failures inside the request error handler so
// they return a JSON error instead of crashing the whole serverless function.
const STATIC_ROUTES: Record<string, () => Promise<unknown>> = {
  'auth/login': () => import('./_routes/auth/login'),
  'auth/logout': () => import('./_routes/auth/logout'),
  'auth/me': () => import('./_routes/auth/me'),
  'members': () => import('./_routes/members/index'),
  'loans': () => import('./_routes/loans/index'),
  'payments': () => import('./_routes/payments/index'),
  'contributions': () => import('./_routes/contributions/index'),
  'expenses': () => import('./_routes/expenses/index'),
  'attendance': () => import('./_routes/attendance/index'),
  'collectibles': () => import('./_routes/collectibles/index'),
  'collectibles/pay': () => import('./_routes/collectibles/pay'),
  'collectibles/monthly-dues': () => import('./_routes/collectibles/monthly-dues'),
  'patronage': () => import('./_routes/patronage/index'),
  'patronage/batches': () => import('./_routes/patronage/batches/index'),
  'patronage/batches/preview': () => import('./_routes/patronage/batches/preview'),
  'fund/opening': () => import('./_routes/fund/opening'),
  'finance/history': () => import('./_routes/finance/history'),
  'reports': () => import('./_routes/reports/index'),
  'reports/export': () => import('./_routes/reports/export'),
  'reports/member': () => import('./_routes/reports/member'),
  'audit': () => import('./_routes/audit/index'),
  'settings': () => import('./_routes/settings/index'),
  'users': () => import('./_routes/users/index'),
  'loan-requests': () => import('./_routes/loan-requests/index'),
  'loan-requests/badge': () => import('./_routes/loan-requests/badge'),
};

const DYNAMIC_ROUTES: Record<string, () => Promise<unknown>> = {
  'members': () => import('./_routes/members/[id]'),
  'loans': () => import('./_routes/loans/[id]'),
  'payments': () => import('./_routes/payments/[id]'),
  'attendance': () => import('./_routes/attendance/[id]'),
  'users': () => import('./_routes/users/[id]'),
  'loan-requests': () => import('./_routes/loan-requests/[id]'),
};

// Single serverless entrypoint to stay within Vercel Hobby function limits.
// Dispatches /api/* requests to the existing route handlers.
export default async function router(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const parts = routeFromRequest(req);
    const key = parts.join('/');

    const staticLoader = STATIC_ROUTES[key];
    if (staticLoader) {
      const handler = await loadHandler(staticLoader);
      await handler(req, res);
      return;
    }

    // Dynamic routes: /api/<resource>/:id
    if (parts.length === 2) {
      const [resource, id] = parts;
      const dynamicLoader = DYNAMIC_ROUTES[resource];
      if (dynamicLoader) {
        const handler = await loadHandler(dynamicLoader);
        // Preserve the param name expected by existing handlers (req.query.id)
        req.query.id = id;
        await handler(req, res);
        return;
      }
    }

    send404(res);
  } catch (err) {
    console.error('[router] request failed:', err);
    res.status(500).setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Server error. Please try again.' }));
  }
}
