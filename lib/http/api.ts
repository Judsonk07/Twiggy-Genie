import { cookies } from 'next/headers';
import { z } from 'zod';
import { SESSION_COOKIE, SESSION_DAYS, sessionUser } from '@/lib/auth/sessions';
import type { Ctx } from '@/lib/domain/context';
import { DomainError, invalidInput, toErrorBody, type ErrorCode } from '@/lib/domain/errors';
import { appUrl } from '@/lib/env';
import { getCtx } from './context';

const STATUS: Partial<Record<ErrorCode, number>> = {
  INVALID_INPUT: 400, UNSUPPORTED_ALLERGEN: 400, UNAUTHORIZED: 401, NOT_FOUND: 404, RATE_LIMITED: 429, INTERNAL: 500, AGENT_UNAVAILABLE: 503,
};

/** Domain errors that are not listed above are conflicts with the current state: 409. */
export function errorResponse(error: unknown): Response {
  if (!(error instanceof DomainError)) console.error('Unexpected error', error);
  const body = toErrorBody(error);
  return Response.json(body, { status: STATUS[body.error.code] ?? 409 });
}

export async function readBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.output<T>> {
  let json: unknown;
  try {
    json = JSON.parse((await req.text()) || '{}');
  } catch {
    throw invalidInput('The request body is not valid JSON.');
  }
  return check(schema, json);
}

export function check<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue?.path.join('.');
  throw invalidInput(`${where ? `${where}: ` : ''}${issue?.message ?? 'Invalid input'}`);
}

/** Cookie-authenticated writes must come from our own pages. */
export function assertSameOrigin(req: Request): void {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const origin = req.headers.get('origin');
  const allowed = new Set([new URL(appUrl()).host, req.headers.get('host')]);
  if (!origin || !URL.canParse(origin) || !allowed.has(new URL(origin).host)) {
    throw new DomainError('UNAUTHORIZED', 'This request did not come from the Twiggy app.');
  }
}

export async function currentUser(ctx: Ctx): Promise<string | null> {
  return sessionUser(ctx, (await cookies()).get(SESSION_COOKIE)?.value);
}

export async function setSessionCookie(token: string | null): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token ?? '', {
    httpOnly: true, secure: appUrl().startsWith('https://'), sameSite: 'lax', path: '/', maxAge: token ? SESSION_DAYS * 86_400 : 0,
  });
}

type Params = Record<string, string>;
type RouteContext = { params: Promise<Params> };

/** A public route: errors become the standard shape. */
export const publicRoute = (fn: (req: Request, ctx: Ctx) => Promise<Response>) => async (req: Request): Promise<Response> => {
  try {
    return await fn(req, await getCtx());
  } catch (error) {
    return errorResponse(error);
  }
};

/** A route for the logged-in user. */
export const userRoute = (fn: (args: { req: Request; ctx: Ctx; userId: string; params: Params }) => Promise<unknown>) =>
  async (req: Request, route: RouteContext): Promise<Response> => {
    try {
      assertSameOrigin(req);
      const ctx = await getCtx();
      const userId = await currentUser(ctx);
      if (!userId) throw new DomainError('UNAUTHORIZED', 'Please log in first.');
      const result = await fn({ req, ctx, userId, params: await route.params });
      return result instanceof Response ? result : Response.json(result);
    } catch (error) {
      return errorResponse(error);
    }
  };
