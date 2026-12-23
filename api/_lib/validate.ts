import { pesosToCentavos } from '../../shared/money';
import { HttpError, badRequest } from './errors';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PHONE_RE = /^[0-9+\-\s()]{7,20}$/;
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,64}$/;

export function requireString(value: unknown, field: string, max = 500): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw badRequest(`${field} is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw badRequest(`${field} is too long (max ${max} characters).`);
  return trimmed;
}

export function optionalString(value: unknown, field: string, max = 1000): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw badRequest(`${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw badRequest(`${field} is too long (max ${max} characters).`);
  return trimmed.length ? trimmed : null;
}

export function requireEmail(value: unknown): string {
  const email = requireString(value, 'Email', 254).toLowerCase();
  if (!EMAIL_RE.test(email)) throw badRequest('Enter a valid email address.');
  return email;
}

/** Accepts either an email address or a plain username (for staff sign-in). */
export function requireLoginIdentifier(value: unknown): string {
  const raw = requireString(value, 'Email or username', 254).toLowerCase();
  if (EMAIL_RE.test(raw) || USERNAME_RE.test(raw)) return raw;
  throw badRequest('Enter a valid email address or username.');
}

export function requireDate(value: unknown, field: string, fallback?: string): string {
  if ((value === undefined || value === null || value === '') && fallback) return fallback;
  if (typeof value !== 'string' || !DATE_RE.test(value)) {
    throw badRequest(`${field} must be a date in YYYY-MM-DD format.`);
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw badRequest(`${field} is not a real date.`);
  }
  return value;
}

export function optionalPhone(value: unknown): string | null {
  const phone = optionalString(value, 'Phone number', 30);
  if (phone === null) return null;
  if (!PHONE_RE.test(phone)) {
    throw badRequest('Phone number may only contain digits, spaces, +, -, and ().');
  }
  return phone;
}

export function requireOneOf<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw badRequest(`${field} must be one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

/** Positive money amount in centavos parsed from a user-entered peso string/number. */
export function requireCentavos(value: unknown, field: string): number {
  let centavos: number;
  try {
    centavos = pesosToCentavos(value as string | number);
  } catch {
    throw badRequest(`${field} must be a valid peso amount with up to 2 decimal places (e.g. 500 or 500.50).`);
  }
  if (centavos <= 0) throw badRequest(`${field} must be greater than zero.`);
  if (!Number.isSafeInteger(centavos)) throw badRequest(`${field} is too large.`);
  return centavos;
}

/** Non-negative integer query parameter with clamping (ignores malformed values). */
export function parseLimit(value: unknown, fallback = 100, max = 200): number {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return fallback;
  const n = Number(value.trim());
  if (!Number.isSafeInteger(n) || n < 1) return fallback;
  return Math.min(n, max);
}

/** Non-negative offset query parameter; malformed values fall back to 0. */
export function parseOffset(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return 0;
  const n = Number(value.trim());
  return Number.isSafeInteger(n) ? n : 0;
}

export function requireIntegerInRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    n = Number(value.trim());
  } else {
    throw badRequest(`${field} must be a whole number between ${min} and ${max}.`);
  }
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw badRequest(`${field} must be a whole number between ${min} and ${max}.`);
  }
  return n;
}

/** Finite number within [min, max], optionally limited to decimal places. */
export function requireNumberInRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
  maxDecimals = 3,
): number {
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    n = Number(value.trim());
  } else {
    throw badRequest(`${field} must be a number between ${min} and ${max}.`);
  }
  if (!Number.isFinite(n) || n < min || n > max) {
    throw badRequest(`${field} must be between ${min} and ${max}.`);
  }
  const text = String(value).trim();
  const decimals = text.includes('.') ? text.split('.')[1].length : 0;
  if (decimals > maxDecimals) {
    throw badRequest(`${field} may have at most ${maxDecimals} decimal places.`);
  }
  return n;
}

export function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw badRequest(`${field} must be true or false.`);
  return value;
}

export function isIsoDate(v: unknown): v is string {
  return typeof v === 'string' && DATE_RE.test(v);
}

export { HttpError };
