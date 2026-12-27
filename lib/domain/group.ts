import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { carts, groupLinks } from '@/lib/db/schema';
import { addToCart, cartView, loadCart } from './cart';
import { asUser, type Ctx } from './context';
import { DomainError, invalidInput, notFound } from './errors';
import { checkDish, normaliseAllergens, normaliseDiet, tighten } from './guardrails';
import { getMenu } from './search';
import { cleanName } from './text';

const LINK_HOURS = 3;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** The host needs a restaurant in the cart first; friends can only add from it. A new link replaces the old one. */
export function createGroupLink(ctx: Ctx, userId: string): Promise<{ token: string; expires_at: string }> {
  return asUser(ctx, userId, async ({ db, now }) => {
    const { cart, lines } = await loadCart(db, userId, { lock: true });
    if (!cart || lines.length === 0) throw new DomainError('EMPTY_CART', 'Add your own dish first. Friends can then add from the same restaurant.');
    await db.update(groupLinks).set({ revokedAt: now() }).where(and(eq(groupLinks.userId, userId), isNull(groupLinks.revokedAt)));
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now().getTime() + LINK_HOURS * 3_600_000);
    await db.insert(groupLinks).values({ userId, cartId: cart.id, tokenHash: hash(token), expiresAt });
    return { token, expires_at: expiresAt.toISOString() };
  });
}

export async function closeGroupLink(ctx: Ctx, userId: string): Promise<void> {
  await ctx.db.update(groupLinks).set({ revokedAt: ctx.now() }).where(and(eq(groupLinks.userId, userId), isNull(groupLinks.revokedAt)));
}

async function resolve(ctx: Ctx, token: string): Promise<{ hostId: string; cartId: string }> {
  const [link] = await ctx.db.select({ hostId: groupLinks.userId, cartId: groupLinks.cartId }).from(groupLinks).innerJoin(carts, eq(groupLinks.cartId, carts.id))
    .where(and(eq(groupLinks.tokenHash, hash(token)), isNull(groupLinks.revokedAt), gt(groupLinks.expiresAt, ctx.now()), eq(carts.status, 'active')));
  if (!link) throw notFound('This group order');
  return link;
}

/** What a friend may see: first name, restaurant, the dishes everyone can have, and the cart lines. No address, budget or diet. */
export async function viewGroup(ctx: Ctx, token: string) {
  const { hostId } = await resolve(ctx, token);
  const state = await loadCart(ctx.db, hostId);
  const cart = cartView(state);
  if (!state.restaurant) return { host: cleanName(state.profile.name).split(' ')[0]!, restaurant: null, dishes: [], items: [] };
  const menu = await getMenu(ctx, hostId, { restaurant_id: state.restaurant.id });
  const byId = new Map(menu.dishes.map((d) => [d.id, d]));
  const allowed = menu.dishes.filter((d) => checkDish({ vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens }, state.constraints).allowed);
  return {
    host: cleanName(state.profile.name).split(' ')[0]!, restaurant: { name: state.restaurant.name, is_open: state.restaurant.isOpen },
    dishes: allowed.map((d) => ({ id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens, jain_friendly: d.jain_friendly })),
    items: cart.items.filter((i) => byId.has(i.dish_id)).map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, added_by: i.added_by })),
  };
}
export type GroupView = Awaited<ReturnType<typeof viewGroup>>;

const FRIEND_MAX = 10;

/** Friends can add, never remove, replace, preview or place. The host's rules and the friend's own both apply to the dish. */
export async function addAsFriend(ctx: Ctx, token: string, input: { name: string; dish_id: string; quantity: number; allergens: string[]; diet?: string }): Promise<GroupView> {
  const { hostId, cartId } = await resolve(ctx, token);
  const name = cleanName(input.name.replace(/,/g, ' ')).slice(0, 30).trim();
  if (!name) throw invalidInput('Please enter your name.');
  if (input.quantity > FRIEND_MAX) throw invalidInput(`You can add at most ${FRIEND_MAX} at a time.`);
  const own = tighten({ diet: 'nonveg', allergens: [] }, { diet: input.diet ? normaliseDiet(input.diet) : null, allergens: normaliseAllergens(input.allergens) });
  await addToCart(ctx, hostId, { dish_id: input.dish_id, quantity: input.quantity }, { addedBy: name, alsoCheck: own, onlyCartId: cartId });
  return viewGroup(ctx, token);
}

