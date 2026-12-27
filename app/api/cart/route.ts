import { cartForAssistant, clearCart, viewCart } from '@/lib/domain/cart';
import { userRoute } from '@/lib/http/api';

export const GET = userRoute(async ({ ctx, userId, viaToken }) => {
  const cart = await viewCart(ctx, userId);
  return viaToken ? cartForAssistant(cart) : cart;
});
export const DELETE = userRoute(async ({ ctx, userId, viaToken }) => {
  const cart = await clearCart(ctx, userId, { keepRules: viaToken });
  return viaToken ? cartForAssistant(cart) : cart;
});
