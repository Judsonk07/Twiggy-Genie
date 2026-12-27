import type { ErrorBody } from '@/lib/domain/errors';

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly details?: Record<string, unknown>) { super(message); }
}

/** Calls our own REST API and turns every failure into a message that can be shown. */
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) });
  } catch {
    throw new ApiError('Could not reach Twiggy. Check your connection and try again.', 'OFFLINE');
  }
  const json = await res.json().catch(() => null) as T | ErrorBody | null;
  if (res.ok && json) return json as T;
  const error = json && typeof json === 'object' && 'error' in json ? json.error : null;
  throw new ApiError(error?.message ?? 'Something went wrong. Please try again.', error?.code ?? 'UNKNOWN', error?.details);
}
export const messageOf = (error: unknown) => (error instanceof ApiError ? error.message : 'Something went wrong. Please try again.');
