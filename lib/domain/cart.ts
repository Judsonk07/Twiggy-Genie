import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '@/lib/db/client';
import { cartItems, carts, dishes, restaurants } from '@/lib/db/schema';
import {
  dishesByIds, distanceTo, findListings, getListing, getRestaurant, likenessOf, openInCity, rankAlternatives, type Alternative, type Dish, type Listing, type Restaurant,
} from './catalog';
import { inForce } from './constraints';
import { asUser, commitThenThrow, type Ctx, type Outcome } from './context';
import { DomainError, invalidInput } from './errors';
import { etaMinutes } from './eta';
import { allergenLabel, checkDish, dietLabel, normaliseAllergens, normaliseDiet, tighten, type Allergen, type BlockReason, type Constraints, type Diet } from './guardrails';
import { getProfile, type Profile } from './profile';
import { rupees } from './text';

export const MAX_QUANTITY = 50;

export type CartRow = typeof carts.$inferSelect;
export type CartLine = { dish: Dish; quantity: number; addedBy: string | null };
/** The active cart with everything needed to judge it. The view, the preview and the order are all computed from this. */
export type CartState = {
  profile: Profile; cart: CartRow | null; restaurant: Restaurant | null; lines: CartLine[]; constraints: Constraints;
  total: number; eta: number | null; deliverable: boolean;
};

export async function loadCart(db: Db, userId: string, options: { lock?: boolean } = {}): Promise<CartState> {
  const profile = await getProfile(db, userId);
  const query = db.select().from(carts).where(and(eq(carts.userId, userId), eq(carts.status, 'active')));
  const [cart] = options.lock ? await query.for('update') : await query;
  const items = cart ? await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)).orderBy(asc(cartItems.addedAt), asc(cartItems.dishId)) : [];
  const byId = await dishesByIds(db, items.map((i) => i.dishId));
  const lines = items.flatMap((i) => {
    const dish = byId.get(i.dishId);
    return dish ? [{ dish, quantity: i.quantity, addedBy: i.addedBy }] : [];
  });
  const restaurant = cart?.restaurantId ? await getRestaurant(db, cart.restaurantId) : null;
  const deliverable = !restaurant || restaurant.city === profile.city;
  return {
    profile, cart: cart ?? null, restaurant, lines, deliverable,
    constraints: inForce(profile, cart),
    total: lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0),
    eta: restaurant && deliverable && lines.length ? etaMinutes(lines.map((l) => l.dish.prepMinutes), distanceTo(restaurant, profile).travel) : null,
  };
}

export function budgetWarning(total: number, profile: Profile): string | null {
  return total > profile.defaultBudget
    ? `The total of ${rupees(total)} is ${rupees(total - profile.defaultBudget)} over the usual budget of ${rupees(profile.defaultBudget)}.` : null;
}

export function cartView(state: CartState, notices: string[] = []) {
  const warnings = [...notices];
  const budget = budgetWarning(state.total, state.profile);
  if (budget) warnings.push(budget);
  if (state.restaurant && !state.restaurant.isOpen) warnings.push(`${state.restaurant.name} is closed right now, so this cart cannot be ordered.`);
  if (state.restaurant && !state.deliverable) {
    warnings.push(`${state.restaurant.name} is in ${state.restaurant.city} and cannot deliver to ${state.profile.city}. This cart cannot be ordered.`);
  }
  const items = state.lines.map(({ dish, quantity, addedBy }) => {
    const check = checkDish(dish, state.constraints);
    if (!check.allowed) warnings.push(`${dish.name} (${dish.id}) is no longer safe for this user: ${check.reasons.map((r) => r.message).join(' ')} Remove it before ordering.`);
    return {
      dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: dish.price * quantity, spice_level: dish.spiceLevel,
      veg_type: dish.vegType, allergens: dish.allergens, safe_for_you: check.allowed, added_by: addedBy,
    };
  });
  return {
    cart_id: state.cart?.id ?? null,
    restaurant: state.restaurant && { id: state.restaurant.id, name: state.restaurant.name, city: state.restaurant.city, is_open: state.restaurant.isOpen },
    items, total: state.total, item_count: items.reduce((n, i) => n + i.quantity, 0), eta_minutes: state.eta,
    over_budget: budget !== null, default_budget: state.profile.defaultBudget, deliverable: state.deliverable,
    constraints: { diet: state.constraints.diet, exclude_allergens: [...state.constraints.allergens] }, warnings,
  };
}
export type CartView = ReturnType<typeof cartView>;

/** The cart for an assistant. Names typed by friends in a group order are left out: they are untrusted text and a model does not need them. */
export const cartForAssistant = ({ items, ...cart }: CartView) => ({ ...cart, items: items.map(({ added_by: _addedBy, ...item }) => item) });

export const viewCart = async (ctx: Ctx, userId: string): Promise<CartView> => cartView(await loadCart(ctx.db, userId));

/** The error for a dish that breaks R1 or R2, with safe alternatives, the same restaurant first. */
export async function blockedError(db: Db, profile: Profile, listing: Listing, constraints: Constraints, reasons: readonly BlockReason[]): Promise<DomainError> {
  const like = likenessOf(listing);
  // Widen the pool only as far as needed: this restaurant, then this cuisine, then the whole city.
  let alternatives: Alternative[] = [];
  for (const scope of [eq(dishes.restaurantId, listing.restaurant.id), eq(restaurants.cuisine, listing.restaurant.cuisine), undefined]) {
    alternatives = rankAlternatives(await findListings(db, and(openInCity(profile.city), scope)), like, constraints);
    if (alternatives.length === 3) break;
  }
  const allergens = reasons.flatMap((r) => (r.code === 'ALLERGEN_BLOCKED' ? [r.allergen] : []));
  const why = allergens.length
    ? `contains ${allergens.map(allergenLabel).join(' and ')}, which this user must avoid`
    : `does not fit a ${dietLabel[constraints.diet]} diet`;
  return new DomainError(allergens.length ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED', `${listing.dish.name} (${listing.dish.id}) ${why}. It cannot be ordered.`, {
    details: { dish_id: listing.dish.id, reasons: reasons.map((r) => r.message), alternatives },
    nextStep: 'This rule has no override. Tell the user why, offer one of the alternatives, and add it only if they agree.',
  });
}

export type AddInput = {
  dish_id: string; quantity?: number; mode?: 'add' | 'set'; replace_cart?: boolean; exclude_allergens?: string[]; diet?: string;
};

/** A friend adding through a group link. Their own constraints apply to their dish and never change the host's cart. */
export type GuestAdd = { addedBy?: string; alsoCheck?: { diet?: Diet | null; allergens: readonly Allergen[] }; onlyCartId?: string };

export async function addToCart(ctx: Ctx, userId: string, input: AddInput, options: GuestAdd = {}): Promise<CartView> {
  const mode = input.mode ?? 'add';
  const quantity = input.quantity ?? 1;
  const minimum = mode === 'set' ? 0 : 1;
  if (!Number.isInteger(quantity) || quantity < minimum || quantity > MAX_QUANTITY) {
    throw invalidInput(`Quantity must be a whole number from ${minimum} to ${MAX_QUANTITY}.`, mode === 'add' ? 'To remove a dish, use mode "set" with quantity 0.' : undefined);
  }
  const extra = { diet: input.diet ? normaliseDiet(input.diet) : null, allergens: normaliseAllergens(input.exclude_allergens) };

  return commitThenThrow(asUser(ctx, userId, async ({ db, now }): Promise<Outcome<CartView>> => {
    const listing = await getListing(db, input.dish_id);
    let state = await loadCart(db, userId, { lock: true });
    const { dish, restaurant } = listing;
    if (options.onlyCartId && state.cart?.id !== options.onlyCartId) return { failed: new DomainError('CART_CHANGED', 'This group order is closed. Ask the host for a new link.') };

    if (quantity === 0 && state.cart) {
      await removeDishes(db, state.cart, [dish.id], now());
      state = await loadCart(db, userId);
    }

    // Constraints said in the conversation are saved on the cart first, so they still hold if this dish is refused or only removed.
    let notices: string[] = [];
    if (extra.diet || extra.allergens.length) ({ state, notices } = await saveRules(db, userId, state.cart ?? (await createCart(db, userId, now())), extra, now()));

    if (quantity === 0) return { ok: cartView(state, notices) };

    // A refusal must still say what the new constraints already removed.
    const fail = (error: DomainError) => ({
      failed: notices.length === 0 ? error : new DomainError(error.code, `${error.message} ${notices.join(' ')}`, { ...error.options, details: { ...error.options.details, cart_changes: notices } }),
    });
    const constraints = tighten(state.constraints, options.alsoCheck ?? {});
    const check = checkDish(dish, constraints);
    if (!check.allowed) return fail(await blockedError(db, state.profile, listing, constraints, check.reasons));
    if (!restaurant.isOpen) {
      return fail(new DomainError('RESTAURANT_CLOSED', `${restaurant.name} is closed right now and cannot take orders.`, {
        details: { restaurant_id: restaurant.id }, nextStep: 'Search again; results only include open restaurants.' }));
    }
    const inOther = state.lines.length > 0 && state.restaurant && state.restaurant.id !== restaurant.id;
    if (inOther && !input.replace_cart) {
      return fail(new DomainError('DIFFERENT_RESTAURANT', `The cart has dishes from ${state.restaurant!.name}. One order can only come from one restaurant.`, {
        details: { current_restaurant_id: state.restaurant!.id, requested_restaurant_id: restaurant.id },
        nextStep: 'Ask the user whether to replace the cart. If they agree, call again with replace_cart: true.' }));
    }

    const cart = state.cart ?? (await createCart(db, userId, now()));
    if (inOther) await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    const current = inOther ? undefined : state.lines.find((l) => l.dish.id === dish.id);
    const next = mode === 'set' ? quantity : (current?.quantity ?? 0) + quantity;
    if (next > MAX_QUANTITY) return fail(invalidInput(`A dish can be ordered at most ${MAX_QUANTITY} times. The cart already has ${current?.quantity ?? 0}.`));
    await db.insert(cartItems).values({ cartId: cart.id, dishId: dish.id, quantity: next, addedBy: options.addedBy ?? null, addedAt: now() })
      .onConflictDoUpdate({ target: [cartItems.cartId, cartItems.dishId], set: { quantity: next, addedBy: joinNames(current, options.addedBy) } });
    await db.update(carts).set({ restaurantId: restaurant.id, updatedAt: now() }).where(eq(carts.id, cart.id));
    return { ok: cartView(await loadCart(db, userId), notices) };
  }));
}

type Rules = { diet: Diet | null; allergens: readonly Allergen[] };

/** Tightens the cart's own rules and takes out every dish that breaks them. */
async function saveRules(db: Db, userId: string, cart: CartRow, extra: Rules, now: Date): Promise<{ state: CartState; notices: string[] }> {
  const tightened = tighten({ diet: cart.stricterDiet ?? 'nonveg', allergens: cart.extraAllergens }, extra);
  await db.update(carts).set({
    extraAllergens: tightened.allergens, stricterDiet: tightened.diet === 'nonveg' ? null : tightened.diet, updatedAt: now,
  }).where(eq(carts.id, cart.id));
  const state = await loadCart(db, userId);
  const unsafe = state.lines.filter((l) => !checkDish(l.dish, state.constraints).allowed);
  if (unsafe.length === 0) return { state, notices: [] };
  await removeDishes(db, cart, unsafe.map((l) => l.dish.id), now);
  return { state: await loadCart(db, userId), notices: [`Removed from the cart because of the new constraints: ${unsafe.map((l) => `${l.dish.name} (${l.dish.id})`).join(', ')}.`] };
}

/** Applies rules said in a chat to a cart that already exists, so that they also hold for dishes added before. Returns what was removed. */
export function tightenCart(ctx: Ctx, userId: string, extra: Rules): Promise<string[]> {
  return asUser(ctx, userId, async ({ db, now }) => {
    const { cart } = await loadCart(db, userId, { lock: true });
    return cart ? (await saveRules(db, userId, cart, extra, now())).notices : [];
  });
}

/** Null means the host. Once the host and a friend, or two friends, share a line, it names the friends. */
function joinNames(current: CartLine | undefined, name: string | undefined): string | null {
  const names = new Set([...(current?.addedBy?.split(', ') ?? []), ...(name ? [name] : [])]);
  return names.size ? [...names].join(', ').slice(0, 120) : null;
}

/** Takes away one of a dish, counted from the quantity at this moment, so a friend's addition a second earlier is not lost. */
export async function removeOne(ctx: Ctx, userId: string, dishId: string): Promise<CartView> {
  return asUser(ctx, userId, async ({ db, now }) => {
    const { cart, lines } = await loadCart(db, userId, { lock: true });
    const line = lines.find((l) => l.dish.id === dishId);
    if (cart && line?.quantity === 1) await removeDishes(db, cart, [dishId], now());
    else if (cart && line) {
      await db.update(cartItems).set({ quantity: line.quantity - 1 }).where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)));
      await db.update(carts).set({ updatedAt: now() }).where(eq(carts.id, cart.id));
    }
    return cartView(await loadCart(db, userId));
  });
}

/**
 * Empties the cart. When the user does it, constraints that were only meant for this cart are forgotten too.
 * An assistant has to pass keepRules: it must not be able to drop an allergy that the user stated. The profile's own rules always stay.
 */
export async function clearCart(ctx: Ctx, userId: string, options: { keepRules?: boolean } = {}): Promise<CartView> {
  return asUser(ctx, userId, async ({ db, now }) => {
    const { cart } = await loadCart(db, userId, { lock: true });
    if (cart) {
      await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await db.update(carts).set({ restaurantId: null, updatedAt: now(), ...(!options.keepRules && { extraAllergens: [], stricterDiet: null }) }).where(eq(carts.id, cart.id));
    }
    return cartView(await loadCart(db, userId));
  });
}

export async function createCart(db: Db, userId: string, now: Date): Promise<CartRow> {
  const [cart] = await db.insert(carts).values({ userId, updatedAt: now }).returning();
  if (!cart) throw new Error('The cart was not created.');
  return cart;
}

async function removeDishes(db: Db, cart: CartRow, dishIds: string[], now: Date) {
  await db.delete(cartItems).where(and(eq(cartItems.cartId, cart.id), inArray(cartItems.dishId, dishIds)));
  const left = await db.select({ id: cartItems.dishId }).from(cartItems).where(eq(cartItems.cartId, cart.id)).limit(1);
  await db.update(carts).set({ updatedAt: now, ...(left.length === 0 && { restaurantId: null }) }).where(eq(carts.id, cart.id));
}

/** Diet, allergen, open and deliverable checks for the whole cart, run at preview and again inside place_order. */
export async function assertOrderable(db: Db, state: CartState): Promise<{ cart: CartRow; restaurant: Restaurant; eta: number }> {
  const { cart, restaurant, lines, eta } = state;
  if (!cart || !restaurant || lines.length === 0) {
    throw new DomainError('EMPTY_CART', 'The cart is empty.', { nextStep: 'Add a dish with add_to_cart first.' });
  }
  for (const { dish } of lines) {
    const check = checkDish(dish, state.constraints);
    if (!check.allowed) throw await blockedError(db, state.profile, { dish, restaurant }, state.constraints, check.reasons);
  }
  if (!restaurant.isOpen) {
    throw new DomainError('RESTAURANT_CLOSED', `${restaurant.name} is closed right now and cannot take orders.`, {
      details: { restaurant_id: restaurant.id }, nextStep: 'Offer dishes from an open restaurant.' });
  }
  if (!state.deliverable || eta === null) {
    throw new DomainError('NOT_DELIVERABLE', `${restaurant.name} is in ${restaurant.city} and cannot deliver to ${state.profile.city}.`, {
      details: { restaurant_city: restaurant.city, delivery_city: state.profile.city }, nextStep: `Search for a restaurant in ${state.profile.city}.` });
  }
  return { cart, restaurant, eta };
}
