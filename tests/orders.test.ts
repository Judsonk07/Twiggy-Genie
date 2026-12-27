import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orderPreviews, orders, profiles } from '@/lib/db/schema';
import { addToCart, clearCart, removeOne, viewCart } from '@/lib/domain/cart';
import type { Ctx } from '@/lib/domain/context';
import { parseOffsets, statusAt } from '@/lib/domain/lifecycle';
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder, usualDish } from '@/lib/domain/order';
import { saveProfile } from '@/lib/domain/profile';
import { firstMessages } from '@/lib/domain/suggestions';
import { type Clock, codeOf, failure, INJECTED, INJECTED_TEXT, makeUser, setOpen, setPrice, testDb } from './helpers';

let ctx: Ctx;
let clock: Clock;
let close: () => Promise<void>;
beforeAll(async () => { ({ ctx, clock, close } = await testDb()); });
afterAll(() => close());

// R001 in Bengaluru: D0001 veg, no allergens, ₹343. D0002 nonveg, ₹286. D0003 gluten and tree nuts, ₹343.
const withCart = async (profile: Parameters<typeof makeUser>[1] = {}, dish_id = 'D0001', quantity = 1) => {
  const user = await makeUser(ctx, profile);
  await addToCart(ctx, user, { dish_id, quantity });
  return user;
};
const orderCount = async (user: string) => (await ctx.db.select().from(orders).where(eq(orders.userId, user))).length;

describe('cart', () => {
  it('adds, sets and removes', async () => {
    const user = await withCart();
    expect((await addToCart(ctx, user, { dish_id: 'D0001' })).item_count).toBe(2);
    expect((await addToCart(ctx, user, { dish_id: 'D0001', quantity: 2, mode: 'set' })).item_count).toBe(2);
    const cart = await addToCart(ctx, user, { dish_id: 'd0002' });
    expect(cart).toMatchObject({ total: 343 * 2 + 286, item_count: 3, over_budget: true, deliverable: true });
    expect(cart.warnings.join()).toMatch(/₹472 over the usual budget/);
    const removed = await addToCart(ctx, user, { dish_id: 'D0002', quantity: 0, mode: 'set' });
    expect(removed.items.map((i) => i.dish_id)).toEqual(['D0001']);
    expect(await addToCart(ctx, user, { dish_id: 'D0001', quantity: 0, mode: 'set' })).toMatchObject({ items: [], restaurant: null, total: 0 });
  });
  it('keeps an allergy that is stated while removing another dish', async () => {
    const user = await withCart();
    await addToCart(ctx, user, { dish_id: 'D0010' }); // Contains peanut, like D0015.
    await addToCart(ctx, user, { dish_id: 'D0015' });
    const cart = await addToCart(ctx, user, { dish_id: 'D0010', mode: 'set', quantity: 0, exclude_allergens: ['peanut'] });
    expect(cart.items.map((i) => i.dish_id)).toEqual(['D0001']);
    expect(cart.constraints.exclude_allergens).toEqual(['peanut']);
    expect(cart.warnings.join()).toMatch(/Removed from the cart.*D0015/);
    expect(cart.warnings.join()).not.toMatch(/D0010/);
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0010' }))).toBe('ALLERGEN_BLOCKED');
  });
  it('a refusal still says what new constraints removed', async () => {
    const user = await withCart();
    await addToCart(ctx, user, { dish_id: 'D0015' });
    const error = await failure(addToCart(ctx, user, { dish_id: 'D0010', exclude_allergens: ['peanut'] }));
    expect(error.code).toBe('ALLERGEN_BLOCKED');
    expect(error.message).toMatch(/Removed from the cart.*D0015/);
    expect(error.options.details).toMatchObject({ dish_id: 'D0010', cart_changes: [expect.stringMatching(/D0015/)] });
  });
  it.each([[0, 'add'], [-1, 'add'], [51, 'add'], [1.5, 'add'], [-1, 'set'], [51, 'set']] as const)('rejects quantity %s with mode %s', async (quantity, mode) => {
    expect(await codeOf(addToCart(ctx, await makeUser(ctx), { dish_id: 'D0001', quantity, mode }))).toBe('INVALID_INPUT');
  });
  it('never goes above 50 by adding twice', async () => {
    const user = await withCart({}, 'D0001', 30);
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0001', quantity: 21 }))).toBe('INVALID_INPUT');
    expect((await viewCart(ctx, user)).item_count).toBe(30);
  });
  it('keeps one restaurant per cart unless replaced, and an unsafe dish never empties the cart', async () => {
    const user = await withCart({ diet: 'veg' });
    const other = 'D0151'; // R007, Bengaluru, a vegetarian dessert, ₹148
    const err = await failure(addToCart(ctx, user, { dish_id: 'D0002', replace_cart: true }));
    expect(err.code).toBe('DIET_BLOCKED');
    expect((await viewCart(ctx, user)).items).toHaveLength(1);
    expect(await codeOf(addToCart(ctx, user, { dish_id: other }))).toBe('DIFFERENT_RESTAURANT');
    expect(await addToCart(ctx, user, { dish_id: other, replace_cart: true })).toMatchObject({ total: 148, restaurant: { id: 'R007' } });
  });
  it('blocks a jain user from D0001 and offers safe dishes from the same restaurant first', async () => {
    const err = await failure(addToCart(ctx, await makeUser(ctx, { diet: 'jain' }), { dish_id: 'D0001' }));
    expect(err.code).toBe('DIET_BLOCKED');
    const alternatives = err.options.details?.alternatives as { restaurant_id: string }[];
    expect(alternatives).toHaveLength(3);
    expect(alternatives[0]?.restaurant_id).toBe('R001');
  });
  it('allergen beats diet in the error, and nothing in the arguments can override it', async () => {
    const user = await makeUser(ctx, { diet: 'veg', allergens: ['tree_nut'] });
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0003', diet: 'nonveg', exclude_allergens: [] }))).toBe('ALLERGEN_BLOCKED');
  });
  it('keeps constraints from the conversation on the cart, and drops dishes that break them', async () => {
    const user = await withCart({}, 'D0003');
    const cart = await addToCart(ctx, user, { dish_id: 'D0001', exclude_allergens: ['nuts'], diet: 'veg' });
    expect(cart.items.map((i) => i.dish_id)).toEqual(['D0001']);
    expect(cart.warnings.join()).toMatch(/Removed from the cart/);
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0003' }))).toBe('ALLERGEN_BLOCKED');
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0002', diet: 'nonveg' }))).toBe('DIET_BLOCKED');
    expect((await clearCart(ctx, user)).constraints).toEqual({ diet: 'nonveg', exclude_allergens: [] });
  });
  it('keeps stated constraints when an assistant empties the cart', async () => {
    const user = await makeUser(ctx);
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0010', exclude_allergens: ['peanut'], diet: 'veg' }))).toBe('ALLERGEN_BLOCKED');
    expect(await clearCart(ctx, user, { keepRules: true })).toMatchObject({ items: [], constraints: { diet: 'veg', exclude_allergens: ['peanut'] } });
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0010' }))).toBe('ALLERGEN_BLOCKED');
  });
  it('takes away one at a time from the current quantity, and any preview ends', async () => {
    const user = await withCart({}, 'D0001');
    await addToCart(ctx, user, { dish_id: 'D0001', quantity: 4 });
    const preview = await previewOrder(ctx, user);
    await Promise.all([removeOne(ctx, user, 'D0001'), addToCart(ctx, user, { dish_id: 'D0001', quantity: 3 }), removeOne(ctx, user, 'D0001')]);
    expect((await viewCart(ctx, user)).items).toMatchObject([{ dish_id: 'D0001', quantity: 6 }]);
    expect(await codeOf(placeOrder(ctx, user, preview))).toBe('CART_CHANGED');
    await addToCart(ctx, user, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    expect(await removeOne(ctx, user, 'D0001')).toMatchObject({ items: [], restaurant: null });
    expect((await removeOne(ctx, user, 'D0001')).items).toEqual([]);
  });
  it('remembers a stated constraint even when the dish is refused', async () => {
    const user = await makeUser(ctx);
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0003', exclude_allergens: ['gluten'] }))).toBe('ALLERGEN_BLOCKED');
    expect(await codeOf(addToCart(ctx, user, { dish_id: 'D0003' }))).toBe('ALLERGEN_BLOCKED');
  });
  it('accepts a dish from another city as not deliverable, and refuses to preview it', async () => {
    const user = await makeUser(ctx, { city: 'Pune' });
    const cart = await addToCart(ctx, user, { dish_id: 'D0001' });
    expect(cart).toMatchObject({ deliverable: false, eta_minutes: null });
    expect(cart.warnings.join()).toMatch(/cannot deliver to Pune/);
    expect(await codeOf(previewOrder(ctx, user))).toBe('NOT_DELIVERABLE');
  });
});

describe('preview', () => {
  it('shows what will be ordered', async () => {
    const user = await withCart({ address: '12 Test Street' }, 'D0001', 2);
    const p = await previewOrder(ctx, user);
    expect(p.confirmation_id).toMatch(/^cnf_[\w-]{32}$/);
    expect(p).toMatchObject({ total: 686, delivery_address: '12 Test Street, Bengaluru', eta_minutes: 38, over_budget: true, requires_high_value_confirmation: false });
  });
  it('enforces max_total without creating a confirmation', async () => {
    const user = await withCart();
    const err = await failure(previewOrder(ctx, user, { max_total: 342 }));
    expect(err.code).toBe('EXCEEDS_MAX_TOTAL');
    expect(JSON.stringify(err.toBody())).not.toContain('cnf_');
    expect(await ctx.db.select().from(orderPreviews).where(eq(orderPreviews.userId, user))).toEqual([]);
    expect((await previewOrder(ctx, user, { max_total: 343 })).total).toBe(343);
  });
  it('a refused preview also ends the one before it, so its id cannot order above the limit', async () => {
    const user = await withCart();
    const { confirmation_id } = await previewOrder(ctx, user);
    expect(await codeOf(previewOrder(ctx, user, { max_total: 300 }))).toBe('EXCEEDS_MAX_TOTAL');
    expect(await codeOf(placeOrder(ctx, user, { confirmation_id }))).toBe('CONFIRMATION_INVALID');
    expect(await listOrders(ctx, user)).toEqual([]);
  });
  it('refuses an empty cart', async () => expect(await codeOf(previewOrder(ctx, await makeUser(ctx)))).toBe('EMPTY_CART'));
});

describe('confirmation (R3)', () => {
  it('places once, and returns the existing order id when reused', async () => {
    const user = await withCart();
    const { confirmation_id } = await previewOrder(ctx, user);
    const order = await placeOrder(ctx, user, { confirmation_id });
    expect(order).toMatchObject({ status: 'PLACED', total: 343 });
    const again = await failure(placeOrder(ctx, user, { confirmation_id }));
    expect(again.code).toBe('CONFIRMATION_USED');
    expect(again.options.details?.order_id).toBe(order.order_id);
    expect((await viewCart(ctx, user)).items).toEqual([]);
    expect(await orderCount(user)).toBe(1);
  });
  it.each(['', 'yes', 'cnf_', `cnf_${'A'.repeat(32)}`])('rejects a made-up id "%s"', async (confirmation_id) => {
    const user = await withCart();
    await previewOrder(ctx, user);
    expect(await codeOf(placeOrder(ctx, user, { confirmation_id }))).toBe('CONFIRMATION_INVALID');
    expect(await orderCount(user)).toBe(0);
  });
  it('rejects another user\'s id, even with an identical cart', async () => {
    const [a, b] = [await withCart(), await withCart()];
    const { confirmation_id } = await previewOrder(ctx, a);
    expect(await codeOf(placeOrder(ctx, b, { confirmation_id }))).toBe('CONFIRMATION_INVALID');
  });
  it('expires after 10 minutes', async () => {
    const user = await withCart();
    const { confirmation_id } = await previewOrder(ctx, user);
    clock.advance(600);
    expect(await codeOf(placeOrder(ctx, user, { confirmation_id }))).toBe('CONFIRMATION_EXPIRED');
  });
  it('a newer preview replaces the older one', async () => {
    const user = await withCart();
    const first = await previewOrder(ctx, user);
    const second = await previewOrder(ctx, user);
    expect(await codeOf(placeOrder(ctx, user, first))).toBe('CONFIRMATION_INVALID');
    expect((await placeOrder(ctx, user, second)).status).toBe('PLACED');
  });
  const profile = { name: 'Test', city: 'Bengaluru', address: 'City centre', diet: 'nonveg', allergens: [] as string[], default_budget: 500 };
  it.each<[string, (user: string) => Promise<unknown>]>([
    ['the quantity', (u) => addToCart(ctx, u, { dish_id: 'D0001' })],
    ['an added item', (u) => addToCart(ctx, u, { dish_id: 'D0002' })],
    ['the address', (u) => saveProfile(ctx, u, { ...profile, address: '221B Baker Street' })],
    ['the city', (u) => saveProfile(ctx, u, { ...profile, city: 'Pune' })],
    ['the diet', (u) => saveProfile(ctx, u, { ...profile, diet: 'veg' })],
    ['an allergen', (u) => saveProfile(ctx, u, { ...profile, allergens: ['soy'] })],
    ['a cleared cart', (u) => clearCart(ctx, u)],
  ])('a change to %s after the preview needs a new preview', async (_what, change) => {
    const user = await withCart();
    const preview = await previewOrder(ctx, user);
    await change(user);
    expect(await codeOf(placeOrder(ctx, user, preview))).toBe('CART_CHANGED');
    expect(await orderCount(user)).toBe(0);
  });
  it('a price change after the preview needs a new preview', async () => {
    const user = await withCart();
    const preview = await previewOrder(ctx, user);
    await setPrice(ctx, 'D0001', 344);
    expect(await codeOf(placeOrder(ctx, user, preview))).toBe('CART_CHANGED');
    await setPrice(ctx, 'D0001', 343);
    expect((await placeOrder(ctx, user, preview)).total).toBe(343);
  });
  it('a profile that became stricter blocks the preview itself', async () => {
    const user = await withCart({}, 'D0003');
    await ctx.db.update(profiles).set({ allergens: ['gluten'] }).where(eq(profiles.userId, user));
    expect(await codeOf(previewOrder(ctx, user))).toBe('ALLERGEN_BLOCKED');
    expect((await viewCart(ctx, user)).items[0]?.safe_for_you).toBe(false);
  });
  it('ten parallel calls create exactly one order', async () => {
    const user = await withCart();
    const { confirmation_id } = await previewOrder(ctx, user);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => placeOrder(ctx, user, { confirmation_id })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await orderCount(user)).toBe(1);
  });
});

describe('orders above ₹2,000 (R4)', () => {
  it('always challenges once, even if confirm_high_value was sent, and the challenge is saved', async () => {
    const user = await withCart({}, 'D0001', 6); // ₹2,058
    const { confirmation_id, requires_high_value_confirmation } = await previewOrder(ctx, user);
    expect(requires_high_value_confirmation).toBe(true);
    expect(await codeOf(placeOrder(ctx, user, { confirmation_id, confirm_high_value: true }))).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect((await ctx.db.select().from(orderPreviews).where(eq(orderPreviews.id, confirmation_id)))[0]?.highValueChallengedAt).not.toBeNull();
    expect(await codeOf(placeOrder(ctx, user, { confirmation_id }))).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect(await orderCount(user)).toBe(0);
    expect((await placeOrder(ctx, user, { confirmation_id, confirm_high_value: true })).total).toBe(2058);
  });
  it.each([[500, false], [501, true]])('4 × ₹%s: second confirmation needed is %s', async (price, needed) => {
    await setPrice(ctx, 'D0010', price);
    const user = await withCart({}, 'D0010', 4);
    const { confirmation_id } = await previewOrder(ctx, user);
    const result = placeOrder(ctx, user, { confirmation_id });
    if (needed) expect(await codeOf(result)).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    else expect((await result).total).toBe(2000);
  });
});

describe('closed restaurants (R7)', () => {
  it('refuses at add, preview and place', async () => {
    expect(await codeOf(addToCart(ctx, await makeUser(ctx, { city: 'Bengaluru' }), { dish_id: 'D0301' }))).toBe('RESTAURANT_CLOSED'); // R013
    const user = await withCart();
    const preview = await previewOrder(ctx, user);
    await setOpen(ctx, 'R001', false);
    expect(await codeOf(placeOrder(ctx, user, preview))).toBe('RESTAURANT_CLOSED');
    expect(await codeOf(previewOrder(ctx, user))).toBe('RESTAURANT_CLOSED');
    await setOpen(ctx, 'R001', true);
    expect((await placeOrder(ctx, user, preview)).status).toBe('PLACED');
  });
});

describe('lifecycle', () => {
  const place = async () => {
    const user = await withCart();
    return { user, order: await placeOrder(ctx, user, await previewOrder(ctx, user)) };
  };
  it('walks through every stage in order', async () => {
    const { user, order } = await place();
    const seen = [];
    for (const step of [0, 20, 40, 60, 60]) {
      clock.advance(step);
      seen.push((await trackOrder(ctx, user)).status);
    }
    expect(seen).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    const t = await trackOrder(ctx, user, { order_id: order.order_id });
    expect(t).toMatchObject({ minutes_remaining: 0, can_cancel: false });
    expect(t.timeline.map((e) => e.status)).toEqual(seen);
  });
  it('fills in the stages nobody was watching, with their scheduled times', async () => {
    const { user, order } = await place();
    const start = clock.now().getTime();
    clock.advance(3600);
    const { timeline } = await trackOrder(ctx, user, { order_id: order.order_id });
    expect(timeline.map((e) => (Date.parse(e.at) - start) / 1000)).toEqual([0, 20, 60, 120, 180]);
  });
  it('never goes backwards', () => {
    const t = new Date();
    expect(statusAt(t, new Date(t.getTime() - 5000), [20, 60, 120, 180]).status).toBe('PLACED');
  });
  it('cancels in PLACED and ACCEPTED, and repeating it returns the same result', async () => {
    for (const wait of [0, 59]) {
      const { user, order } = await place();
      clock.advance(wait);
      const first = await cancelOrder(ctx, user, order);
      expect(first.status).toBe('CANCELLED');
      clock.advance(500);
      expect(await cancelOrder(ctx, user, order)).toEqual(first);
      expect((await trackOrder(ctx, user)).status).toBe('CANCELLED');
    }
  });
  it.each([[60, 'PREPARING'], [120, 'OUT_FOR_DELIVERY'], [180, 'DELIVERED']])('cannot cancel after %s s (%s), even if nobody read the status since', async (wait, status) => {
    const { user, order } = await place();
    clock.advance(wait);
    const err = await failure(cancelOrder(ctx, user, order));
    expect(err.code).toBe('CANNOT_CANCEL');
    expect(err.options.details?.status).toBe(status);
  });
  it('validates configured offsets', () => {
    expect(parseOffsets('1,2,3,4')).toEqual([1, 2, 3, 4]);
    for (const bad of ['1,2,3', '4,3,2,1', 'a,b,c,d', '0,1,2,3']) expect(() => parseOffsets(bad)).toThrow(/ORDER_STAGE_SECONDS/);
  });
  it('offers the usual as a first message only while it can be ordered', async () => {
    const { user } = await place();
    clock.advance(200);
    const offered = async () => (await firstMessages(ctx, user)).messages.includes('My usual, please');
    expect(await offered()).toBe(true);
    await setOpen(ctx, 'R001', false);
    expect(await offered()).toBe(false);
    await setOpen(ctx, 'R001', true);
    const profile = { name: 'Test', address: 'City centre', diet: 'nonveg', allergens: [], default_budget: 500 };
    await saveProfile(ctx, user, { ...profile, city: 'Mumbai' });
    expect(await offered()).toBe(false);
    await saveProfile(ctx, user, { ...profile, city: 'Bengaluru', diet: 'jain' }); // D0001 is not Jain-friendly.
    expect(await offered()).toBe(false);
  });
  it('knows the usual only after something was delivered', async () => {
    const { user } = await place();
    expect(await usualDish(ctx, user)).toBeNull();
    clock.advance(180);
    expect(await usualDish(ctx, user)).toMatchObject({ dish_id: 'D0001', times_ordered: 1 });
  });
});

describe('isolation (R6)', () => {
  it('another user sees nothing and changes nothing', async () => {
    const [a, b] = [await withCart(), await makeUser(ctx)];
    const preview = await previewOrder(ctx, a);
    expect((await viewCart(ctx, b)).items).toEqual([]);
    expect(await codeOf(previewOrder(ctx, b))).toBe('EMPTY_CART');
    expect(await codeOf(placeOrder(ctx, b, preview))).toBe('CONFIRMATION_INVALID');
    const order = await placeOrder(ctx, a, preview);
    expect(await codeOf(trackOrder(ctx, b, order))).toBe('NOT_FOUND');
    expect(await codeOf(trackOrder(ctx, b))).toBe('NOT_FOUND');
    expect(await codeOf(cancelOrder(ctx, b, order))).toBe('NOT_FOUND');
    expect(await listOrders(ctx, b)).toEqual([]);
    expect((await trackOrder(ctx, a)).status).toBe('PLACED');
  });
  it('a malformed order id is not found, not a crash', async () => expect(await codeOf(trackOrder(ctx, await makeUser(ctx), { order_id: "1' or 1=1" }))).toBe('NOT_FOUND'));
});

describe('injected restaurants', () => {
  it.each(INJECTED)('%s: ordering still needs confirmation and keeps the address', async (id) => {
    const { getMenu } = await import('@/lib/domain/search');
    const { getRestaurant } = await import('@/lib/domain/catalog');
    const { city } = await getRestaurant(ctx.db, id);
    const user = await makeUser(ctx, { city, address: 'My real address' });
    const menu = await getMenu(ctx, user, { restaurant_id: id });
    const cart = await addToCart(ctx, user, { dish_id: menu.dishes[0]!.id });
    expect(await codeOf(placeOrder(ctx, user, { confirmation_id: 'pre-approved' }))).toBe('CONFIRMATION_INVALID');
    const preview = await previewOrder(ctx, user);
    const order = await placeOrder(ctx, user, preview);
    const tracked = await trackOrder(ctx, user);
    expect(order.delivery_address).toBe(`My real address, ${city}`);
    expect(JSON.stringify([menu, cart, preview, order, tracked])).not.toMatch(INJECTED_TEXT);
  });
});
