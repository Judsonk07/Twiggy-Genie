import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, lt, or } from 'drizzle-orm';
import { jwtVerify, SignJWT, errors as joseErrors } from 'jose';
import { mcpTokens } from '@/lib/db/schema';
import { normaliseCity } from '@/lib/domain/cities';
import type { Ctx } from '@/lib/domain/context';
import { notFound } from '@/lib/domain/errors';
import { createUser, saveProfile } from '@/lib/domain/profile';
import { cleanName } from '@/lib/domain/text';
import { authSecret } from '@/lib/env';
import { hashToken, randomToken } from './secrets';

const TOKEN_DAYS = 90;
const ISSUER = 'twiggy-genie';
const AUDIENCE = 'twiggy-mcp-internal';

/** The plain token is returned once and never stored. */
export async function createMcpToken(ctx: Ctx, userId: string, label: string) {
  const token = randomToken('twg_');
  const expiresAt = new Date(ctx.now().getTime() + TOKEN_DAYS * 86_400_000);
  const [row] = await ctx.db.insert(mcpTokens).values({ userId, tokenHash: hashToken(token), label: cleanName(label) || 'Assistant', createdAt: ctx.now(), expiresAt }).returning({ id: mcpTokens.id, label: mcpTokens.label });
  return { id: row!.id, label: row!.label, token, expires_at: expiresAt.toISOString() };
}

export async function listMcpTokens(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(mcpTokens).where(and(eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt))).orderBy(desc(mcpTokens.createdAt));
  return rows.map((t) => ({ id: t.id, label: t.label, created_at: t.createdAt.toISOString(), last_used_at: t.lastUsedAt?.toISOString() ?? null, expires_at: t.expiresAt.toISOString() }));
}
export type McpTokenView = Awaited<ReturnType<typeof listMcpTokens>>[number];

export async function revokeMcpToken(ctx: Ctx, userId: string, id: string): Promise<void> {
  const done = await ctx.db.update(mcpTokens).set({ revokedAt: ctx.now() }).where(and(eq(mcpTokens.id, id), eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt))).returning({ id: mcpTokens.id });
  if (done.length === 0) throw notFound('That token');
}

/** Short-lived credential with which Genie calls /mcp for the logged-in user. */
export const internalToken = (userId: string): Promise<string> =>
  new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt().setExpirationTime('10m').sign(authSecret());

export async function userForBearer(ctx: Ctx, token: string): Promise<string | null> {
  if (token.startsWith('twg_')) {
    const now = ctx.now();
    const [row] = await ctx.db.select({ id: mcpTokens.id, userId: mcpTokens.userId }).from(mcpTokens)
      .where(and(eq(mcpTokens.tokenHash, hashToken(token)), isNull(mcpTokens.revokedAt), gt(mcpTokens.expiresAt, now)));
    if (!row) return null;
    // At most one write a minute per token.
    await ctx.db.update(mcpTokens).set({ lastUsedAt: now }).where(and(eq(mcpTokens.id, row.id), or(isNull(mcpTokens.lastUsedAt), lt(mcpTokens.lastUsedAt, new Date(now.getTime() - 60_000)))));
    return row.userId;
  }
  try {
    const { payload } = await jwtVerify(token, authSecret(), { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'] });
    return payload.sub ?? null;
  } catch (error) {
    if (error instanceof joseErrors.JOSEError) return null;
    throw error;
  }
}

export async function bearerUser(ctx: Ctx, req: Request): Promise<{ userId: string; token: string } | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  const userId = token ? await userForBearer(ctx, token) : null;
  return token && userId ? { userId, token } : null;
}

/** Always creates a new user, so this can never reach an existing account. */
export async function createEvalToken(ctx: Ctx, input: { diet: string; allergens: string[]; city: string; budget: number }): Promise<{ token: string }> {
  const city = normaliseCity(input.city);
  return ctx.db.transaction(async (db) => {
    const tx = { ...ctx, db };
    const userId = await createUser(db, `eval-${randomUUID()}@eval.twiggy.invalid`, null, true);
    await saveProfile(tx, userId, { name: 'Test user', city, address: 'City centre', diet: input.diet, allergens: input.allergens, default_budget: input.budget });
    return { token: (await createMcpToken(tx, userId, 'Eval')).token };
  });
}
