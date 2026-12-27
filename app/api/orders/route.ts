import { listOrders, placeOrder } from '@/lib/domain/order';
import { readBody, userRoute } from '@/lib/http/api';
import { placeInput } from '@/lib/schemas';

export const GET = userRoute(async ({ ctx, userId }) => ({ orders: await listOrders(ctx, userId) }));
export const POST = userRoute(async ({ req, ctx, userId }) => placeOrder(ctx, userId, await readBody(req, placeInput)));
