import { clearCart, viewCart } from '@/lib/domain/cart';
import { userRoute } from '@/lib/http/api';

export const GET = userRoute(({ ctx, userId }) => viewCart(ctx, userId));
export const DELETE = userRoute(({ ctx, userId }) => clearCart(ctx, userId));
