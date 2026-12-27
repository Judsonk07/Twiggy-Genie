import { z } from 'zod';
import { createEvalToken } from '@/lib/auth/tokens';
import { publicRoute, readBody } from '@/lib/http/api';
import { clientIp, rateLimit } from '@/lib/http/limits';

const body = z.object({
  diet: z.string({ error: 'diet is required: veg, jain, eggetarian or nonveg.' }).max(40),
  allergens: z.array(z.string().max(60)).max(30).nullish().transform((v) => v ?? []),
  city: z.string().max(60).nullish().transform((v) => v ?? 'Bengaluru'),
  budget: z.number().int().min(1).max(100_000).nullish().transform((v) => v ?? 500),
});

export const POST = publicRoute(async (req, ctx) => {
  await rateLimit(ctx, `eval:${clientIp(req)}`, 600);
  return Response.json(await createEvalToken(ctx, await readBody(req, body)));
});
