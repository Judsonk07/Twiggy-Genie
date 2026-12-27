import { z } from 'zod';
import { revokeMcpToken } from '@/lib/auth/tokens';
import { check, userRoute } from '@/lib/http/api';

export const DELETE = userRoute(async ({ ctx, userId, params }) => {
  await revokeMcpToken(ctx, userId, check(z.uuid('Unknown token.'), params.id));
  return { ok: true };
});
