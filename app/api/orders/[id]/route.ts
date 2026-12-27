import { trackOrder } from '@/lib/domain/order';
import { userRoute } from '@/lib/http/api';

export const GET = userRoute(({ ctx, userId, params }) => trackOrder(ctx, userId, { order_id: params.id }));
