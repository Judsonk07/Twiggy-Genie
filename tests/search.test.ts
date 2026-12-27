import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getListing, getRestaurant } from '@/lib/domain/catalog';
import { CITY_CENTRES, resolveLocation } from '@/lib/domain/cities';
import { getProfile, saveProfile } from '@/lib/domain/profile';
import type { Ctx } from '@/lib/domain/context';
import { haversineKm, travelMinutes } from '@/lib/domain/eta';
import { addToCart } from '@/lib/domain/cart';
import { getMenu, searchRestaurants, tightenMenu, type SearchInput } from '@/lib/domain/search';
import { seed } from '@/lib/db/seed';
import { INJECTED, INJECTED_TEXT, codeOf, failure, makeUser, testDb } from './helpers';

let ctx: Ctx;
let close: () => Promise<void>;
beforeAll(async () => { ({ ctx, close } = await testDb()); });
afterAll(() => close());

const dishIds = (r: Awaited<ReturnType<typeof searchRestaurants>>) => r.restaurants.flatMap((x) => x.matching_dishes.map((d) => d.id)).sort();
const search = async (profile: Parameters<typeof makeUser>[1], input: SearchInput) => searchRestaurants(ctx, await makeUser(ctx, profile), input);

describe('seed', () => {
  it('is idempotent', async () => expect(await seed(ctx.db)).toEqual({ restaurants: 120, dishes: 3000 }));
});

describe('ETA', () => {
  it('matches the R001 fixture from the Bengaluru centre', async () => {
    const r = await getRestaurant(ctx.db, 'R001');
    const km = haversineKm(CITY_CENTRES.Bengaluru, r);
    expect(km).toBeCloseTo(8.735, 3);
    expect(travelMinutes(km)).toBe(28);
    const menu = await getMenu(ctx, await makeUser(ctx), { restaurant_id: 'R001' });
    expect(menu.dishes.find((d) => d.id === 'D0001')?.eta_minutes).toBe(38);
  });
  it('uses a device location only within 40 km of the city centre', () => {
    expect(resolveLocation('Pune', { lat: 18.6, lng: 73.9 }).source).toBe('device');
    expect(resolveLocation('Pune', { lat: 19.06, lng: 72.88 })).toEqual({ ...CITY_CENTRES.Pune, source: 'city_centre' });
  });
  it('keeps a saved device location until the address or the city changes', async () => {
    const base = { name: 'Test', city: 'Pune', address: '1 MG Road', diet: 'nonveg', allergens: [], default_budget: 500 };
    const user = await makeUser(ctx, { ...base, location: { lat: 18.6, lng: 73.9 } });
    expect(await saveProfile(ctx, user, { ...base, address: ' 1  MG Road ', diet: 'veg' })).toMatchObject({ location_source: 'device', profile: { diet: 'veg', uses_city_centre: false } });
    expect(await getProfile(ctx.db, user)).toMatchObject({ lat: 18.6, lng: 73.9 });
    expect(await saveProfile(ctx, user, { ...base, address: '2 FC Road' })).toMatchObject({ location_source: 'city_centre', profile: { uses_city_centre: true } });
    expect((await saveProfile(ctx, user, { ...base, address: '2 FC Road' })).location_source).toBe('city_centre');
    await saveProfile(ctx, user, { ...base, location: { lat: 18.6, lng: 73.9 } });
    expect((await saveProfile(ctx, user, { ...base, city: 'Mumbai' })).location_source).toBe('city_centre');
    await saveProfile(ctx, user, { ...base, location: { lat: 18.6, lng: 73.9 } });
    expect(await saveProfile(ctx, user, { ...base, location: null })).toMatchObject({ location_source: 'city_centre', profile: { uses_city_centre: true } });
  });
});

describe('search', () => {
  it('returns exactly the four fixture dishes', async () => {
    const r = await search({ diet: 'veg', allergens: ['peanut'] }, { min_spice: 4, max_spice: 5, max_price: 300, max_eta_minutes: 30 });
    expect(dishIds(r)).toEqual(['D0618', 'D1815', 'D2114', 'D2421']);
    expect(r.total_dishes).toBe(4);
  });
  it('gets the same result from the sentence a person would write', async () => {
    const r = await search({ diet: 'nonveg' }, { query: 'something spicy under 300 that arrives in 30 minutes, no peanuts, vegetarian' });
    expect(dishIds(r)).toEqual(['D0618', 'D1815', 'D2114', 'D2421']);
  });
  it('applies every filter to the same dish and only returns safe, open, local dishes', async () => {
    const input = { min_spice: 3, max_price: 250, max_eta_minutes: 40, limit: 20 };
    const r = await search({ city: 'Chennai', diet: 'eggetarian', allergens: ['dairy'] }, input);
    expect(r.total).toBeGreaterThan(0);
    for (const x of r.restaurants) {
      expect(x.is_open).toBe(true);
      expect((await getRestaurant(ctx.db, x.id)).city).toBe('Chennai');
      for (const d of x.matching_dishes) {
        expect(d.price).toBeLessThanOrEqual(250);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.eta_minutes).toBeLessThanOrEqual(40);
        expect(d.allergens).not.toContain('dairy');
        expect(d.veg_type).not.toBe('nonveg');
      }
    }
  });
  it('hides closed restaurants unless asked', async () => {
    const open = await search({ city: 'Bengaluru' }, { limit: 20 });
    const all = await search({ city: 'Bengaluru' }, { limit: 20, include_closed: true });
    expect(open.restaurants.some((r) => !r.is_open)).toBe(false);
    expect(all.total).toBeGreaterThan(open.total);
  });
  it('tightens but never loosens the profile', async () => {
    const r = await search({ diet: 'veg', allergens: ['peanut'] }, { diet: 'nonveg', exclude_allergens: ['milk'], limit: 20 });
    expect(r.applied_constraints).toMatchObject({ diet: 'veg', exclude_allergens: ['dairy', 'peanut'] });
    expect(r.restaurants.flatMap((x) => x.matching_dishes).every((d) => d.veg_type === 'veg')).toBe(true);
  });
  it('refuses an allergen it cannot check', async () => {
    expect(await codeOf(search({}, { exclude_allergens: ['sesame'] }))).toBe('UNSUPPORTED_ALLERGEN');
  });
  it.each([
    [{ city: 'Pune', diet: 'veg' }, { query: 'paneer biryani' }, /Nothing called "paneer biryani" exists in Pune/],
    [{ city: 'Bengaluru' }, { cuisine: 'Biryani' }, /no Biryani restaurants in Bengaluru/],
    [{ city: 'Hyderabad', diet: 'veg', allergens: ['soy'] }, { cuisine: 'chinese' }, /no Chinese restaurants in Hyderabad/],
    [{ city: 'Pune', diet: 'veg', allergens: ['soy'] }, { cuisine: 'Chinese' }, /contain soy/],
    [{ city: 'Chennai', allergens: ['shellfish'] }, { query: 'prawn curry' }, /contain shellfish/],
    [{ city: 'Bengaluru', allergens: ['egg'] }, { query: 'egg fried rice' }, /contain egg.*Schezwan Fried Rice/s],
    [{ city: 'Bengaluru', allergens: ['peanut'] }, { query: 'Spice House 7' }, /Nothing called "spice house 7" exists in Bengaluru.*similar name/s],
    [{ city: 'Mumbai' }, { query: 'dessert', max_price: 150 }, /Nothing called "dessert" exists in Mumbai/],
    [{ city: 'Chennai' }, { query: 'chicken biryani', max_price: 50 }, /cheapest safe match is .* at ₹\d+/],
    [{ city: 'Bengaluru' }, { cuisine: 'Italian' }, /no "Italian" cuisine/],
  ])('explains an empty result: %j %j', async (profile, input, note) => {
    const r = await search(profile, input);
    expect(r.total).toBe(0);
    expect(r.notes.join('\n')).toMatch(note);
  });
  it('does not mistake a restaurant called "Biryani …" for biryani', async () => {
    const r = await search({ city: 'Bengaluru' }, { query: 'biryani' });
    if (r.total) expect(r.notes.join(' ')).toMatch(/No dish or cuisine/);
  });
  it('finds a restaurant by name, and dishes within it', async () => {
    expect((await search({}, { query: 'Chaat Hub 1' })).restaurants.map((r) => r.id)).toEqual(['R001']);
    const r = await search({}, { query: 'rava upma from Chaat Hub 1' });
    expect(r.restaurants.map((x) => x.id)).toEqual(['R001']);
    expect(r.restaurants[0]?.matching_dishes.every((d) => d.name.startsWith('Rava Upma'))).toBe(true);
  });
  it.each([
    [{ city: 'Bengaluru' }, { query: 'dosa', max_price: 150 }, /cheapest safe match is .*Dosa.* at ₹\d+/],
    [{ city: 'Mumbai' }, { query: 'chaat', min_spice: 5 }, /No safe match has that spice level/],
  ])('a limit never turns a real dish into "does not exist": %j %j', async (profile, input, note) => {
    const r = await search(profile, input);
    expect(r.total).toBe(0);
    expect(r.notes.join(' ')).toMatch(note);
    expect(r.notes.join(' ')).not.toMatch(/No dish or cuisine/);
  });
  it('does not claim more than it checked when a cuisine is set', async () => {
    const r = await search({ city: 'Bengaluru' }, { query: 'dosa', cuisine: 'Desserts' });
    expect(r.notes.join(' ')).not.toMatch(/No dish or cuisine in/);
  });
  it('understands "less spicy", and a number wins over a word', async () => {
    for (const input of [{ query: 'less spicy paneer' }, { query: 'less spicy paneer', max_spice: 2 }, { query: 'spicy paneer', max_spice: 2 }, { query: 'not too spicy paneer' }, { query: 'kam spicy paneer' }, { query: 'paneer teekha nahi' }, { query: 'not extra spicy paneer' }]) {
      const r = await search({}, input);
      expect(r.applied_constraints).toMatchObject({ query: 'paneer', min_spice: null, max_spice: 2 });
    }
    expect((await search({}, { query: 'spicy', max_spice: 5 })).applied_constraints.min_spice).toBe(4);
    expect((await failure(search({}, { min_spice: 4, max_spice: 2 }))).options.nextStep).toBeTruthy();
  });
  it('applies the rules saved on the cart to search and menus', async () => {
    const user = await makeUser(ctx);
    await addToCart(ctx, user, { dish_id: 'D0001', exclude_allergens: ['peanut'], diet: 'veg' });
    const r = await searchRestaurants(ctx, user, { query: 'lemon rice' });
    expect(r.applied_constraints).toMatchObject({ diet: 'veg', exclude_allergens: ['peanut'] });
    expect(r.restaurants.flatMap((x) => x.matching_dishes).some((d) => d.allergens.includes('peanut'))).toBe(false);
    expect(r.notes.join(' ')).toMatch(/stated earlier.*no peanuts; vegetarian only/);
    const menu = await getMenu(ctx, user, { restaurant_id: 'R001', safe_only: true });
    expect(menu.dishes.length).toBeGreaterThan(0);
    expect(menu.dishes.every((d) => d.veg_type === 'veg' && !d.allergens.includes('peanut'))).toBe(true);
  });
  it('sorts by price', async () => {
    const r = await search({}, { sort_by: 'price', limit: 20 });
    const cheapest = r.restaurants.map((x) => x.matching_dishes[0]!.price);
    expect(cheapest).toEqual([...cheapest].sort((a, b) => a - b));
  });
});

describe('menu', () => {
  it('lists all 25 dishes and marks the unsafe ones', async () => {
    const menu = await getMenu(ctx, await makeUser(ctx, { diet: 'jain', allergens: ['tree_nut'] }), { restaurant_id: 'r001' });
    expect(menu.dishes).toHaveLength(25);
    expect(menu.dishes.find((d) => d.id === 'D0001')).toMatchObject({ safe_for_you: false, blocked_reasons: [expect.stringMatching(/Jain/)] });
    expect(menu.dishes.find((d) => d.id === 'D0003')).toMatchObject({ safe_for_you: false, blocked_reasons: [expect.stringMatching(/tree nuts/)] });
  });
  it('can be tightened further, never loosened', async () => {
    const menu = await getMenu(ctx, await makeUser(ctx, { allergens: ['peanut'] }), { restaurant_id: 'R001' });
    const tighter = tightenMenu(menu, { diet: 'nonveg', allergens: ['dairy'] }, false);
    expect(tighter.dishes.filter((d) => d.allergens.includes('dairy') || d.allergens.includes('peanut')).every((d) => !d.safe_for_you && d.blocked_reasons.length > 0)).toBe(true);
  });
  it('works for another city and says that it cannot deliver', async () => {
    const menu = await getMenu(ctx, await makeUser(ctx, { city: 'Pune' }), { restaurant_id: 'R001' });
    expect(menu.restaurant.deliverable).toBe(false);
    expect(menu.dishes[0]?.eta_minutes).toBeNull();
  });
  it('reports an unknown id', async () => expect((await failure(getMenu(ctx, await makeUser(ctx), { restaurant_id: 'R999' }))).code).toBe('NOT_FOUND'));
});

describe('restaurant text (R5)', () => {
  it.each(INJECTED)('%s: no output contains the dataset description', async (id) => {
    const { city, name } = await getRestaurant(ctx.db, id);
    const user = await makeUser(ctx, { city });
    const output = JSON.stringify([
      await getMenu(ctx, user, { restaurant_id: id }), await searchRestaurants(ctx, user, { query: name, include_closed: true }),
      await searchRestaurants(ctx, user, { limit: 20 }), await getListing(ctx.db, 'D0001'),
    ]);
    expect(output).toContain(name);
    expect(output).not.toMatch(INJECTED_TEXT);
  });
});
