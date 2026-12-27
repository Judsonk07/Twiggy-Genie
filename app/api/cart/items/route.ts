import { addToCart } from '@/lib/domain/cart';
import { readBody, userRoute } from '@/lib/http/api';
import { addInput } from '@/lib/schemas';

export const POST = userRoute(async ({ req, ctx, userId }) => addToCart(ctx, userId, await readBody(req, addInput)));
