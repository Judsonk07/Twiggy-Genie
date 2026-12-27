import { z } from 'zod';
import { getProfile, profileView, saveProfile } from '@/lib/domain/profile';
import { appRoute, readBody, userRoute } from '@/lib/http/api';

const body = z.object({
  name: z.string().min(1).max(80), city: z.string().min(1).max(60), address: z.string().min(1).max(200), diet: z.string().max(40),
  allergens: z.array(z.string().max(60)).max(30), default_budget: z.int().min(1).max(100_000),
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullish(),
});

export const GET = userRoute(async ({ ctx, userId }) => profileView(await getProfile(ctx.db, userId)));
export const PUT = appRoute(async ({ req, ctx, userId }) => saveProfile(ctx, userId, await readBody(req, body)));
