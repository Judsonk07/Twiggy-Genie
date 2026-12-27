import { addToCart, cartForAssistant, removeOne } from '@/lib/domain/cart';
import { check, readBody, userRoute } from '@/lib/http/api';
import { addInput } from '@/lib/schemas';

export const POST = userRoute(async ({ req, ctx, userId, viaToken }) => {
  const cart = await addToCart(ctx, userId, await readBody(req, addInput));
  return viaToken ? cartForAssistant(cart) : cart;
});
/** Takes away one of the dish named in ?dish_id=. */
export const DELETE = userRoute(async ({ req, ctx, userId, viaToken }) => {
  const { dish_id } = check(addInput.pick({ dish_id: true }), Object.fromEntries(new URL(req.url).searchParams));
  const cart = await removeOne(ctx, userId, dish_id);
  return viaToken ? cartForAssistant(cart) : cart;
});
