import { getMenu } from '@/lib/domain/search';
import { check, userRoute } from '@/lib/http/api';
import { menuInput } from '@/lib/schemas';

export const GET = userRoute(async ({ req, ctx, userId, params }) =>
  getMenu(ctx, userId, check(menuInput, { ...Object.fromEntries(new URL(req.url).searchParams), restaurant_id: params.id })));
