import { and, eq, gt, lt } from 'drizzle-orm';
import { sessions, users } from '@/lib/db/schema';
import type { Ctx } from '@/lib/domain/context';
import { DomainError, invalidInput } from '@/lib/domain/errors';
import { createUser } from '@/lib/domain/profile';
import { hashPassword, verifyPassword } from './passwords';
import { hashToken, randomToken } from './secrets';

export const SESSION_COOKIE = 'twiggy_session';
export const SESSION_DAYS = 30;

async function startSession(ctx: Ctx, userId: string): Promise<{ token: string; userId: string }> {
  const token = randomToken();
  await ctx.db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, ctx.now())));
  await ctx.db.insert(sessions).values({ tokenHash: hashToken(token), userId, expiresAt: new Date(ctx.now().getTime() + SESSION_DAYS * 86_400_000) });
  return { token, userId };
}

export async function signUp(ctx: Ctx, email: string, password: string) {
  if (password.length < 8) throw invalidInput('Use a password with at least 8 characters.');
  return startSession(ctx, await createUser(ctx.db, email, await hashPassword(password)));
}

export async function logIn(ctx: Ctx, email: string, password: string) {
  const [user] = await ctx.db.select().from(users).where(eq(users.email, email.toLowerCase()));
  const ok = await verifyPassword(password, user?.passwordHash);
  if (!user || !ok) throw new DomainError('UNAUTHORIZED', 'The email or password is not correct.');
  return startSession(ctx, user.id);
}

export const endSession = (ctx: Ctx, token: string) => ctx.db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));

export async function sessionUser(ctx: Ctx, token: string | undefined): Promise<string | null> {
  if (!token) return null;
  const [row] = await ctx.db.select({ userId: sessions.userId }).from(sessions).where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, ctx.now())));
  return row?.userId ?? null;
}
