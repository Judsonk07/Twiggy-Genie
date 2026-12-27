import { lt, sql } from 'drizzle-orm';
import { rateLimits } from '@/lib/db/schema';
import type { Ctx } from '@/lib/domain/context';
import { DomainError } from '@/lib/domain/errors';

/** Fixed one-minute windows in the database, so the limit holds across serverless instances. */
export async function rateLimit(ctx: Ctx, key: string, perMinute: number): Promise<void> {
  const windowStart = new Date(Math.floor(ctx.now().getTime() / 60_000) * 60_000);
  const [row] = await ctx.db.insert(rateLimits).values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } }).returning({ count: rateLimits.count });
  if (row?.count === 1) await ctx.db.delete(rateLimits).where(lt(rateLimits.windowStart, new Date(windowStart.getTime() - 3_600_000)));
  if ((row?.count ?? 0) > perMinute) throw new DomainError('RATE_LIMITED', 'Too many attempts. Please wait a minute and try again.');
}

/** The platform's proxy sets this header. Without a proxy every caller shares one bucket. */
export const clientIp = (req: Request): string => req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct';
