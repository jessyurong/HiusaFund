export class HttpError extends Error {
  readonly status: number;
  readonly details?: string;

  constructor(status: number, message: string, details?: string) {
    super(message);
    this.status = status;
    this.details = details;
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string, details?: string) =>
  new HttpError(400, message, details);
export const unauthorized = (message = 'Not signed in.') => new HttpError(401, message);
export const forbidden = (message = 'Your role does not allow this action.') =>
  new HttpError(403, message);
export const notFound = (message = 'Not found.') => new HttpError(404, message);
export const conflict = (message: string) => new HttpError(409, message);
export const tooManyRequests = (message = 'Too many attempts. Try again later.') =>
  new HttpError(429, message);

/** True for a PostgreSQL unique violation, optionally narrowed to a constraint name fragment. */
export function isUniqueViolation(err: unknown, constraintFragment?: string): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; constraint?: string };
  if (e.code !== '23505') return false;
  if (!constraintFragment || typeof e.constraint !== 'string') return true;
  return e.constraint.includes(constraintFragment);
}
