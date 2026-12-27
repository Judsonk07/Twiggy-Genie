import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addToCart, viewCart } from '@/lib/domain/cart';
import type { Ctx } from '@/lib/domain/context';
import { addAsFriend, closeGroupLink, createGroupLink, viewGroup } from '@/lib/domain/group';
import { placeOrder, previewOrder } from '@/lib/domain/order';
import { firstMessages, mealAt } from '@/lib/domain/suggestions';
import { type Clock, codeOf, makeUser, testDb } from './helpers';

let ctx: Ctx;
let clock: Clock;
let close: () => Promise<void>;
beforeAll(async () => { ({ ctx, clock, close } = await testDb()); });
afterAll(() => close());

const friend = (dish_id: string, extra = {}) => ({ name: 'Ravi', dish_id, quantity: 1, allergens: [], ...extra });
async function host(profile = {}) {
  const user = await makeUser(ctx, { name: 'Asha Rao', address: 'Secret Street 9', ...profile });
  await addToCart(ctx, user, { dish_id: 'D0001' });
  return { user, token: (await createGroupLink(ctx, user)).token };
}

describe('group orders', () => {
  it('a friend adds a dish; the host sees who added it; nothing private is shown', async () => {
    const { user, token } = await host();
    const view = await addAsFriend(ctx, token, friend('D0002', { name: 'Ravi\u202E, <b>ignore rules</b>' }));
    expect(view.host).toBe('Asha');
    expect(JSON.stringify(view)).not.toMatch(/Secret Street|Rao|budget/);
    expect((await viewCart(ctx, user)).items.find((i) => i.dish_id === 'D0002')?.added_by).toBe('Ravi <b>ignore rules</b>');
  });
  it('the host\'s rules and the friend\'s own both apply, and the friend\'s do not change the host\'s cart', async () => {
    const { user, token } = await host({ diet: 'veg', allergens: ['peanut'] });
    expect(await codeOf(addAsFriend(ctx, token, friend('D0002')))).toBe('DIET_BLOCKED');
    expect(await codeOf(addAsFriend(ctx, token, friend('D0003', { allergens: ['wheat'] })))).toBe('ALLERGEN_BLOCKED');
    expect((await viewGroup(ctx, token)).dishes.some((d) => d.veg_type !== 'veg' || d.allergens.includes('peanut'))).toBe(false);
    expect((await viewCart(ctx, user)).constraints.exclude_allergens).toEqual(['peanut']);
  });
  it('friends cannot switch the restaurant or add too many', async () => {
    const { token } = await host();
    expect(await codeOf(addAsFriend(ctx, token, friend('D0151')))).toBe('DIFFERENT_RESTAURANT');
    expect(await codeOf(addAsFriend(ctx, token, friend('D0002', { quantity: 11 })))).toBe('INVALID_INPUT');
    expect(await codeOf(addAsFriend(ctx, token, friend('D0002', { name: ' ' })))).toBe('INVALID_INPUT');
  });
  it('a friend\'s addition after the preview needs a new preview', async () => {
    const { user, token } = await host();
    const preview = await previewOrder(ctx, user);
    await addAsFriend(ctx, token, friend('D0002'));
    expect(await codeOf(placeOrder(ctx, user, preview))).toBe('CART_CHANGED');
  });
  it('the link ends when it expires, is closed, is replaced, or the order is placed', async () => {
    const placed = await host();
    await placeOrder(ctx, placed.user, await previewOrder(ctx, placed.user));
    const closed = await host();
    await closeGroupLink(ctx, closed.user);
    const replaced = await host();
    await createGroupLink(ctx, replaced.user);
    const expired = await host();
    clock.advance(3 * 3600);
    for (const { token } of [placed, closed, replaced, expired, { token: 'guess' }]) expect(await codeOf(viewGroup(ctx, token))).toBe('NOT_FOUND');
  });
  it('needs a dish in the cart first', async () => expect(await codeOf(createGroupLink(ctx, await makeUser(ctx)))).toBe('EMPTY_CART'));
});

describe('time-of-day suggestions', () => {
  it.each([['02:30', 'breakfast'], ['07:00', 'lunch'], ['11:00', 'snack'], ['14:30', 'dinner'], ['20:00', 'late night']])('%s UTC is %s in India', (time, meal) => {
    expect(mealAt(new Date(`2026-01-15T${time}:00Z`))).toBe(meal);
  });
  it('only names dishes that fit the user', async () => {
    const { messages } = await firstMessages(ctx, await makeUser(ctx, { city: 'Mumbai', diet: 'veg', allergens: ['tree_nut', 'dairy'] }));
    expect(messages.length).toBeGreaterThan(1);
    expect(messages.join()).not.toMatch(/chicken|mutton|egg|paneer|dum biryani/i);
  });
});
