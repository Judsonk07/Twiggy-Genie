import { counts } from '@/lib/db/seed';
import { publicRoute } from '@/lib/http/api';

export const dynamic = 'force-dynamic';

export const GET = publicRoute(async (_req, ctx) => {
  const seeded = await counts(ctx.db);
  const ok = seeded.restaurants === 120 && seeded.dishes === 3000;
  return Response.json({ ok, ...seeded }, { status: ok ? 200 : 503 });
});
