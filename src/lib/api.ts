// Thin JSON fetch wrapper shared by all pages.

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}

export async function api<T = unknown>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body } = options;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Network error. Check your connection and try again.', 0);
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // non-JSON response body — fall through to generic message
  }

  if (!res.ok) {
    const message =
      typeof data.error === 'string' && data.error.length > 0
        ? data.error
        : res.status === 401
          ? 'Please sign in again.'
          : 'Something went wrong. Please try again.';
    throw new ApiError(message, res.status);
  }

  return data as T;
}

/**
 * Download an authenticated file (e.g. a CSV report export) and hand it to the
 * browser's download flow. Returns the filename from Content-Disposition.
 */
export async function downloadFile(path: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin' });
  } catch {
    throw new ApiError('Network error. Check your connection and try again.', 0);
  }

  if (!res.ok) {
    let data: Record<string, unknown> = {};
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      // non-JSON error body — fall through to a generic message
    }
    const message =
      typeof data.error === 'string' && data.error.length > 0
        ? data.error
        : res.status === 401
          ? 'Please sign in again.'
          : 'Could not generate the export. Please try again.';
    throw new ApiError(message, res.status);
  }

  const disposition = res.headers.get('Content-Disposition') ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match ? match[1] : 'hiusa-report.csv';
  const blob = await res.blob();

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
