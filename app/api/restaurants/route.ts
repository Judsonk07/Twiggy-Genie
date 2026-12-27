import { searchRestaurants } from '@/lib/domain/search';
import { check, userRoute } from '@/lib/http/api';
import { searchInput } from '@/lib/schemas';

export const GET = userRoute(async ({ req, ctx, userId }) => {
  const query = new URL(req.url).searchParams;
  const raw: Record<string, unknown> = Object.fromEntries(query);
  if (query.has('exclude_allergens')) raw.exclude_allergens = query.getAll('exclude_allergens').flatMap((v) => v.split(','));
  return searchRestaurants(ctx, userId, check(searchInput, raw));
});
