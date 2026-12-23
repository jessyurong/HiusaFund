import type { VercelRequest, VercelResponse } from '@vercel/node';
import { HttpError } from './errors';

export type ApiHandler = (req: VercelRequest, res: VercelResponse) => Promise<void>;

export function json(res: VercelResponse, status: number, body: unknown): void {
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

/**
 * Wrap an API handler with uniform error handling:
 * HttpError → its status, anything else → 500 with a logged server error.
 */
export function handler(fn: ApiHandler) {
  return async (req: VercelRequest, res: VercelResponse): Promise<void> => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof HttpError) {
        json(res, err.status, { error: err.message, details: err.details });
        return;
      }
      console.error(`[api] unhandled error in ${req.url}:`, err);
      const message = err instanceof Error ? err.message : '';
      if (message === 'DATABASE_URL is not set' || message.startsWith('SESSION_SECRET must be set')) {
        json(res, 500, { error: `Server configuration error: ${message}` });
        return;
      }
      if (message.includes('password authentication failed') || message.includes('does not exist')) {
        json(res, 500, {
          error: 'Database connection failed. Check DATABASE_URL in Vercel and run the database migrations.',
        });
        return;
      }
      json(res, 500, { error: 'Server error. Please try again.' });
    }
  };
}

export function requireMethod(req: VercelRequest, ...methods: string[]): void {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!methods.includes(method)) {
    const err = new HttpError(405, `Method ${method} not allowed.`);
    throw err;
  }
}

/** Read a JSON body as a plain object (Vercel parses it for us). */
export function readBody(req: VercelRequest): Record<string, unknown> {
  const body = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}

export function clientIp(req: VercelRequest): string | null {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress ?? null;
}
