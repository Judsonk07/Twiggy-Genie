import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import type { Db } from '@/lib/db/client';
import { carts, dishes, orderEvents, orderItems, orderPreviews, orders, restaurants, type AddressSnapshot } from '@/lib/db/schema';
import { assertOrderable, budgetWarning, loadCart, type CartState } from './cart';
import { asUser, commitThenThrow, type Ctx, type Outcome } from './context';
import { DomainError, invalidInput, notFound } from './errors';
import { canCancel, isFinal, statusAt, type OrderStatus } from './lifecycle';
import { cleanName, rupees } from './text';

export const HIGH_VALUE_LIMIT = 2000;
export const PREVIEW_SECONDS = 600;

const addressOf = ({ profile: p }: CartState): AddressSnapshot => ({ text: p.addressText, city: p.city, lat: p.lat, lng: p.lng });

/** Covers everything the user approved. If any of it changes, the confirmation id no longer matches (R3). */
export function cartHash(state: CartState): string {
  const canonical = JSON.stringify([
    state.cart?.id ?? null, state.restaurant?.id ?? null,
    state.lines.map((l) => [l.dish.id, l.quantity, l.dish.price] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    Object.values(addressOf(state)), state.constraints.diet, [...state.constraints.allergens].sort(),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

const linesView = (state: CartState) => state.lines.map((l) => ({
  dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price: l.dish.price, line_total: l.dish.price * l.quantity, veg_type: l.dish.vegType,
}));

function previewView(state: CartState, p: { id: string; expiresAt: Date; eta: number; restaurant: { id: string; name: string } }) {
  const budget = budgetWarning(state.total, state.profile);
  const highValue = state.total > HIGH_VALUE_LIMIT;
  return {
    confirmation_id: p.id, expires_at: p.expiresAt.toISOString(), restaurant: { id: p.restaurant.id, name: p.restaurant.name }, items: linesView(state), total: state.total,
    delivery_address: `${state.profile.addressText}, ${state.profile.city}`, eta_minutes: p.eta, over_budget: budget !== null,
    requires_high_value_confirmation: highValue,
    warnings: [...(budget ? [budget] : []), ...(highValue ? [`Orders above ${rupees(HIGH_VALUE_LIMIT)} need a second, separate yes from the user.`] : [])],
  };
}
export type PreviewResult = ReturnType<typeof previewView>;

export async function previewOrder(ctx: Ctx, userId: string, input: { max_total?: number } = {}) {
  return commitThenThrow(asUser(ctx, userId, async ({ db, now }): Promise<Outcome<PreviewResult>> => {
    const state = await loadCart(db, userId, { lock: true });
    const { cart, restaurant, eta } = await assertOrderable(db, state);
    // Older previews end here even when this one is refused: an id from before the user named a limit must not order above it.
    await db.update(orderPreviews).set({ supersededAt: now() })
      .where(and(eq(orderPreviews.userId, userId), isNull(orderPreviews.consumedAt), isNull(orderPreviews.supersededAt)));
    if (input.max_total !== undefined && state.total > input.max_total) {
      return { failed: new DomainError('EXCEEDS_MAX_TOTAL', `The total is ${rupees(state.total)}, which is ${rupees(state.total - input.max_total)} above the limit of ${rupees(input.max_total)}.`, {
        details: { total: state.total, max_total: input.max_total },
        nextStep: 'Lower the quantity or choose cheaper dishes. Raise the limit only if the user asks for that.' }) };
    }
    const id = `cnf_${randomBytes(24).toString('base64url')}`;
    const expiresAt = new Date(now().getTime() + Math.min(ctx.previewSeconds ?? PREVIEW_SECONDS, PREVIEW_SECONDS) * 1000);
    await db.insert(orderPreviews).values({
      id, userId, cartId: cart.id, cartHash: cartHash(state), total: state.total, address: addressOf(state), etaMinutes: eta, createdAt: now(), expiresAt,
    });
    return { ok: previewView(state, { id, expiresAt, eta, restaurant }) };
  }));
}

const PREVIEW_AGAIN = 'Call preview_order, show the new preview to the user, and ask for a yes.';

export async function placeOrder(ctx: Ctx, userId: string, input: { confirmation_id: string; confirm_high_value?: boolean }) {
  return commitThenThrow(asUser(ctx, userId, async ({ db, now }): Promise<Outcome<Awaited<ReturnType<typeof placedView>>>> => {
    const at = now();
    const [preview] = await db.select().from(orderPreviews)
      .where(and(eq(orderPreviews.id, input.confirmation_id.trim()), eq(orderPreviews.userId, userId))).for('update');
    if (!preview) return { failed: new DomainError('CONFIRMATION_INVALID', 'This confirmation id is not valid.', { nextStep: PREVIEW_AGAIN }) };
    if (preview.consumedAt) {
      return { failed: new DomainError('CONFIRMATION_USED', 'This confirmation id was already used. The order exists and was not placed again.', {
        details: { order_id: preview.orderId }, nextStep: 'Use track_order to see the existing order.' }) };
    }
    if (preview.supersededAt) return { failed: new DomainError('CONFIRMATION_INVALID', 'A newer preview replaced this confirmation id.', { nextStep: PREVIEW_AGAIN }) };
    if (preview.expiresAt <= at) return { failed: new DomainError('CONFIRMATION_EXPIRED', 'This confirmation id has expired.', { nextStep: PREVIEW_AGAIN }) };

    const state = await loadCart(db, userId, { lock: true });
    if (state.cart?.id !== preview.cartId || cartHash(state) !== preview.cartHash) {
      return { failed: new DomainError('CART_CHANGED', 'The cart, address, diet or allergens changed after the preview, so the approval no longer applies.', { nextStep: PREVIEW_AGAIN }) };
    }
    const { cart, restaurant, eta } = await assertOrderable(db, state);

    if (state.total > HIGH_VALUE_LIMIT && !(preview.highValueChallengedAt && input.confirm_high_value === true)) {
      // Returned, not thrown, so that the challenge is committed.
      if (!preview.highValueChallengedAt) await db.update(orderPreviews).set({ highValueChallengedAt: at }).where(eq(orderPreviews.id, preview.id));
      return { failed: new DomainError('HIGH_VALUE_CONFIRMATION_REQUIRED', `The total is ${rupees(state.total)}. Orders above ${rupees(HIGH_VALUE_LIMIT)} need a second confirmation. Nothing has been ordered yet.`, {
        details: { total: state.total, limit: HIGH_VALUE_LIMIT, confirmation_id: preview.id },
        nextStep: 'Tell the user the total and ask again. Only after a new, separate yes, call place_order with the same confirmation_id and confirm_high_value: true.' }) };
    }

    const [order] = await db.insert(orders).values({
      userId, restaurantId: restaurant.id, previewId: preview.id, total: state.total, address: preview.address, etaMinutes: eta, status: 'PLACED', placedAt: at,
    }).returning();
    if (!order) throw new Error('The order was not created.');
    await db.insert(orderItems).values(state.lines.map((l) => ({ orderId: order.id, dishId: l.dish.id, name: l.dish.name, unitPrice: l.dish.price, quantity: l.quantity })));
    await db.insert(orderEvents).values({ orderId: order.id, status: 'PLACED', at });
    await db.update(orderPreviews).set({ consumedAt: at, orderId: order.id }).where(eq(orderPreviews.id, preview.id));
    await db.update(carts).set({ status: 'ordered', updatedAt: at }).where(eq(carts.id, cart.id));
    return { ok: await placedView(db, order, restaurant.name) };
  }));
}
export type PlacedOrder = Awaited<ReturnType<typeof placedView>>;

type OrderRow = typeof orders.$inferSelect;

async function itemsOf(db: Db, orderId: string) {
  const rows = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.dishId));
  return rows.map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice, line_total: i.unitPrice * i.quantity }));
}

const placedView = async (db: Db, order: OrderRow, restaurantName: string) => ({
  order_id: order.id, status: order.status, restaurant: { id: order.restaurantId, name: restaurantName }, total: order.total,
  eta_minutes: order.etaMinutes, delivery_address: `${order.address.text}, ${order.address.city}`, items: await itemsOf(db, order.id),
});

/**
 * Writes the stages that are due and returns the up-to-date row. There is no background worker, so every read does this.
 * The caller holds the row lock.
 */
async function advance(ctx: Ctx, order: OrderRow): Promise<OrderRow> {
  if (isFinal(order.status)) return order;
  const { status, events } = statusAt(order.placedAt, ctx.now(), ctx.offsets);
  if (status === order.status) return order;
  await ctx.db.insert(orderEvents).values(events.map((e) => ({ orderId: order.id, ...e }))).onConflictDoNothing();
  await ctx.db.update(orders).set({ status }).where(eq(orders.id, order.id));
  return { ...order, status };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function lockOrder(tx: Ctx, userId: string, orderId: string | undefined): Promise<OrderRow> {
  const id = orderId?.trim();
  if (id && !UUID.test(id)) throw notFound('That order');
  const [order] = await tx.db.select().from(orders).where(and(eq(orders.userId, userId), id ? eq(orders.id, id) : undefined))
    .orderBy(desc(orders.placedAt)).limit(1).for('update');
  if (!order) throw id ? notFound('That order') : notFound('An order', 'The user has not placed any order yet.');
  return advance(tx, order);
}

async function trackView(ctx: Ctx, order: OrderRow) {
  const events = await ctx.db.select().from(orderEvents).where(eq(orderEvents.orderId, order.id)).orderBy(asc(orderEvents.at));
  const [restaurant] = await ctx.db.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, order.restaurantId));
  const deliveredAt = order.placedAt.getTime() + ctx.offsets[3] * 1000;
  return {
    order_id: order.id, status: order.status, restaurant: { id: order.restaurantId, name: cleanName(restaurant?.name ?? '') },
    timeline: events.map((e) => ({ status: e.status, at: e.at.toISOString() })),
    minutes_remaining: isFinal(order.status) ? 0 : Math.max(0, Math.ceil((deliveredAt - ctx.now().getTime()) / 60_000)),
    eta_minutes: order.etaMinutes, total: order.total, can_cancel: canCancel(order.status), placed_at: order.placedAt.toISOString(),
    cancelled_at: order.cancelledAt?.toISOString() ?? null, items: await itemsOf(ctx.db, order.id),
  };
}
export type TrackedOrder = Awaited<ReturnType<typeof trackView>>;

export const trackOrder = (ctx: Ctx, userId: string, input: { order_id?: string } = {}): Promise<TrackedOrder> =>
  asUser(ctx, userId, async (tx) => trackView(tx, await lockOrder(tx, userId, input.order_id)));

export function cancelOrder(ctx: Ctx, userId: string, input: { order_id: string }) {
  if (!input.order_id.trim()) throw invalidInput('order_id is required.');
  return commitThenThrow(asUser(ctx, userId, async (tx): Promise<Outcome<{ order_id: string; status: OrderStatus; cancelled_at: string }>> => {
    const order = await lockOrder(tx, userId, input.order_id);
    if (order.status === 'CANCELLED' && order.cancelledAt) {
      return { ok: { order_id: order.id, status: order.status, cancelled_at: order.cancelledAt.toISOString() } };
    }
    if (!canCancel(order.status)) {
      return { failed: new DomainError('CANNOT_CANCEL', `The order is already ${order.status}. It can only be cancelled before the restaurant starts preparing it.`, {
        details: { status: order.status }, nextStep: 'Tell the user the current status.' }) };
    }
    const at = tx.now();
    await tx.db.update(orders).set({ status: 'CANCELLED', cancelledAt: at }).where(eq(orders.id, order.id));
    await tx.db.insert(orderEvents).values({ orderId: order.id, status: 'CANCELLED', at });
    return { ok: { order_id: order.id, status: 'CANCELLED', cancelled_at: at.toISOString() } };
  }));
}

/** Newest first. */
export function listOrders(ctx: Ctx, userId: string, limit = 20) {
  return asUser(ctx, userId, async (tx) => {
    const stale = await tx.db.select().from(orders).where(and(eq(orders.userId, userId), notInArray(orders.status, ['DELIVERED', 'CANCELLED']))).for('update');
    for (const order of stale) await advance(tx, order);
    const rows = await tx.db.select({ order: orders, restaurant: restaurants.name }).from(orders).innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(limit);
    const items = rows.length ? await tx.db.select().from(orderItems).where(inArray(orderItems.orderId, rows.map((r) => r.order.id))) : [];
    return rows.map(({ order, restaurant }) => ({
      order_id: order.id, status: order.status, restaurant: { id: order.restaurantId, name: cleanName(restaurant) }, total: order.total, eta_minutes: order.etaMinutes,
      placed_at: order.placedAt.toISOString(), can_cancel: canCancel(order.status),
      items: items.filter((i) => i.orderId === order.id).map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice })),
    }));
  });
}
export type OrderSummary = Awaited<ReturnType<typeof listOrders>>[number];

/** "Your usual": the dish ordered most often in delivered orders, the most recent one on a tie. Null until something was delivered. */
export async function usualDish(ctx: Ctx, userId: string) {
  await listOrders(ctx, userId, 1); // brings statuses up to date
  const rows = await ctx.db.select({ dishId: orderItems.dishId, name: dishes.name, restaurantId: orders.restaurantId, restaurant: restaurants.name, quantity: orderItems.quantity })
    .from(orderItems).innerJoin(orders, eq(orderItems.orderId, orders.id)).innerJoin(dishes, eq(orderItems.dishId, dishes.id)).innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(and(eq(orders.userId, userId), eq(orders.status, 'DELIVERED'))).orderBy(desc(orders.placedAt)).limit(200);
  const groups = [...Map.groupBy(rows, (r) => r.dishId).values()].sort((a, b) => b.length - a.length); // stable, so recent wins ties
  const top = groups[0]?.[0];
  return top ? { dish_id: top.dishId, name: cleanName(top.name), restaurant_id: top.restaurantId, restaurant: cleanName(top.restaurant), quantity: top.quantity, times_ordered: groups[0]!.length } : null;
}

/** Whether a confirmation id could still be used right now. Genie's turn gate asks before it offers place_order. */
export async function previewIsCurrent(ctx: Ctx, userId: string, confirmationId: string): Promise<boolean> {
  const [preview] = await ctx.db.select().from(orderPreviews).where(and(eq(orderPreviews.id, confirmationId), eq(orderPreviews.userId, userId)));
  if (!preview || preview.consumedAt || preview.supersededAt || preview.expiresAt <= ctx.now()) return false;
  const state = await loadCart(ctx.db, userId);
  return state.cart?.id === preview.cartId && cartHash(state) === preview.cartHash;
}
