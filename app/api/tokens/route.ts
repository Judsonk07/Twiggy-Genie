import { z } from 'zod';
import { createMcpToken, listMcpTokens } from '@/lib/auth/tokens';
import { readBody, appRoute } from '@/lib/http/api';
import { rateLimit } from '@/lib/http/limits';

export const GET = appRoute(async ({ ctx, userId }) => ({ tokens: await listMcpTokens(ctx, userId) }));
export const POST = appRoute(async ({ req, ctx, userId }) => {
  await rateLimit(ctx, `tokens:${userId}`, 20);
  return createMcpToken(ctx, userId, (await readBody(req, z.object({ label: z.string().max(80).default('') }))).label);
});
