import { z } from 'zod';
import { createMcpToken, listMcpTokens } from '@/lib/auth/tokens';
import { readBody, userRoute } from '@/lib/http/api';
import { rateLimit } from '@/lib/http/limits';

export const GET = userRoute(async ({ ctx, userId }) => ({ tokens: await listMcpTokens(ctx, userId) }));
export const POST = userRoute(async ({ req, ctx, userId }) => {
  await rateLimit(ctx, `tokens:${userId}`, 20);
  return createMcpToken(ctx, userId, (await readBody(req, z.object({ label: z.string().max(80).default('') }))).label);
});
