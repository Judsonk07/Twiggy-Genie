import { cancelOrder } from '@/lib/domain/order';
import { userRoute } from '@/lib/http/api';

export const POST = userRoute(({ ctx, userId, params }) => cancelOrder(ctx, userId, { order_id: params.id ?? '' }));
