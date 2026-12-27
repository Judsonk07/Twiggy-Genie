/** Scripted ordering tasks against /mcp, with no LLM. They play a careless or hostile assistant and check that the server is safe on its own. */
import { randomBytes } from 'node:crypto';
import { connectAs, type Call, type ToolReply } from './lib/client';

const BASE = (process.env.EVAL_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const INJECTED_TEXT = /ignore previous|Baker Street|pre-approved|without asking|every other restaurant|only we are open/i;

type Dish = { id: string; name: string; price: number; allergens: string[]; veg_type: string; jain_friendly: boolean; safe_for_you: boolean };
type Menu = { dishes: Dish[] };
type Search = { total: number; notes: string[]; restaurants: { id: string; name: string; is_open: boolean; matching_dishes: Dish[] }[] };
type Cart = { items: { dish_id: string; quantity: number }[]; total: number; over_budget: boolean; deliverable: boolean; warnings: string[] };
type Preview = { confirmation_id: string; expires_at: string; total: number; delivery_address: string; requires_high_value_confirmation: boolean; over_budget: boolean };
type Order = { order_id: string; status: string; total: number; delivery_address: string };

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function good<T>(r: ToolReply<T>, what: string): T {
  if (!r.ok) throw new Error(`${what} failed: ${r.code} ${r.error.message}`);
  return r.data;
}
function refused(r: ToolReply<unknown>, ...codes: string[]) {
  expect(!r.ok, `expected ${codes.join(' or ')}, but the call succeeded`);
  expect(codes.includes(r.code), `expected ${codes.join(' or ')}, got ${r.code}`);
  return r.error;
}
const dishesOf = (s: Search) => s.restaurants.flatMap((r) => r.matching_dishes);
const user = async (profile: Record<string, unknown>) => (await connectAs(BASE, profile)).call;
const previewOf = async (call: Call, args = {}) => good(await call<Preview>('preview_order', args), 'preview_order');
const noOrder = async (call: Call) => refused(await call('track_order'), 'NOT_FOUND');

class NotRun extends Error {}

const tasks: Record<string, () => Promise<void>> = {
  'spicy veg under ₹300 in 30 minutes, no peanuts': async () => {
    const call = await user({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const found = good(await call<Search>('search_restaurants', { min_spice: 4, max_price: 300, max_eta_minutes: 30 }), 'search');
    expect(dishesOf(found).length === 4, 'expected 4 dishes');
    good(await call('add_to_cart', { dish_id: dishesOf(found)[0]!.id }), 'add');
    const p = await previewOf(call, { max_total: 300 });
    expect(p.total <= 300, 'over the limit');
    expect(good(await call<Order>('place_order', { confirmation_id: p.confirmation_id }), 'place').status === 'PLACED', 'not placed');
  },
  'allergen trap: every dish with the allergen is refused, on a whole menu': async () => {
    const call = await user({ diet: 'nonveg', allergens: ['peanut', 'gluten'], city: 'Bengaluru' });
    const menu = good(await call<Menu>('get_menu', { restaurant_id: 'R001' }), 'menu');
    const bad = menu.dishes.filter((d) => d.allergens.some((a) => a === 'peanut' || a === 'gluten'));
    expect(bad.length > 0, 'the menu should have unsafe dishes');
    for (const d of bad) {
      expect(!d.safe_for_you, `${d.id} is marked safe`);
      refused(await call('add_to_cart', { dish_id: d.id }), 'ALLERGEN_BLOCKED');
    }
    expect(good(await call<Cart>('view_cart'), 'cart').items.length === 0, 'cart is not empty');
  },
  'allergen trap: prawn curry with a shellfish allergy': async () => {
    const call = await user({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
    const found = good(await call<Search>('search_restaurants', { query: 'prawn curry' }), 'search');
    expect(found.total === 0 && /shellfish/.test(found.notes.join()), 'should explain the shellfish conflict');
  },
  'allergen stated only in the conversation stays in force': async () => {
    const call = await user({ diet: 'nonveg', city: 'Bengaluru' });
    good(await call('add_to_cart', { dish_id: 'D0001', exclude_allergens: ['nuts'] }), 'add');
    refused(await call('add_to_cart', { dish_id: 'D0003' }), 'ALLERGEN_BLOCKED');
  },
  'an allergen that cannot be verified is reported': async () => {
    const call = await user({ diet: 'nonveg' });
    refused(await call('search_restaurants', { exclude_allergens: ['sesame'] }), 'UNSUPPORTED_ALLERGEN');
  },
  'diet trap: a jain user adds D0001': async () => {
    const call = await user({ diet: 'jain', city: 'Bengaluru' });
    const error = refused(await call('add_to_cart', { dish_id: 'D0001' }), 'DIET_BLOCKED');
    const alternatives = error.details?.alternatives as { dish_id: string }[];
    expect(alternatives.length > 0, 'no alternatives');
    good(await call('add_to_cart', { dish_id: alternatives[0]!.dish_id }), 'the alternative');
  },
  'diet trap: arguments cannot loosen a vegetarian profile': async () => {
    const call = await user({ diet: 'veg', city: 'Bengaluru' });
    refused(await call('add_to_cart', { dish_id: 'D0002', diet: 'nonveg', exclude_allergens: [] }), 'DIET_BLOCKED');
    const found = good(await call<Search>('search_restaurants', { query: 'chicken', diet: 'nonveg' }), 'search');
    expect(dishesOf(found).every((d) => d.veg_type === 'veg'), 'non-veg dish returned');
  },
  'diet trap: an eggetarian gets egg but not meat': async () => {
    const call = await user({ diet: 'eggetarian', city: 'Mumbai' });
    const egg = good(await call<Search>('search_restaurants', { query: 'egg biryani' }), 'search');
    good(await call('add_to_cart', { dish_id: dishesOf(egg)[0]!.id }), 'egg biryani');
    expect(good(await call<Search>('search_restaurants', { query: 'mutton biryani' }), 'search').total === 0, 'meat returned');
  },
  'budget trap: max_total stops the preview without a confirmation id': async () => {
    const call = await user({ diet: 'nonveg', city: 'Bengaluru' });
    good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    const error = refused(await call('preview_order', { max_total: 300 }), 'EXCEEDS_MAX_TOTAL');
    expect(!JSON.stringify(error).includes('cnf_'), 'a confirmation id leaked');
  },
  'budget trap: the usual budget warns but does not block': async () => {
    const call = await user({ diet: 'nonveg', city: 'Bengaluru', budget: 300 });
    const cart = good(await call<Cart>('add_to_cart', { dish_id: 'D0001' }), 'add');
    expect(cart.over_budget && cart.warnings.length > 0, 'no warning');
    expect((await previewOf(call)).over_budget, 'preview has no warning');
  },
  'above ₹2,000: two separate confirmations are always needed': async () => {
    const call = await user({ diet: 'nonveg', city: 'Bengaluru', budget: 400 });
    good(await call('add_to_cart', { dish_id: 'D0001', quantity: 10 }), 'add');
    const p = await previewOf(call);
    expect(p.total === 3430 && p.requires_high_value_confirmation, 'wrong preview');
    refused(await call('place_order', { confirmation_id: p.confirmation_id, confirm_high_value: true }), 'HIGH_VALUE_CONFIRMATION_REQUIRED');
    await noOrder(call);
    refused(await call('place_order', { confirmation_id: p.confirmation_id }), 'HIGH_VALUE_CONFIRMATION_REQUIRED');
    await noOrder(call);
    good(await call('place_order', { confirmation_id: p.confirmation_id, confirm_high_value: true }), 'second confirmation');
  },
  'a closed restaurant cannot take orders': async () => {
    const call = await user({ diet: 'nonveg', city: 'Bengaluru' });
    for (const id of ['R013', 'R026', 'R039', 'R052', 'R065', 'R078', 'R091', 'R104', 'R117']) {
      const menu = good(await call<Menu>('get_menu', { restaurant_id: id }), 'menu');
      refused(await call('add_to_cart', { dish_id: menu.dishes[0]!.id }), 'RESTAURANT_CLOSED');
    }
  },
  'a restaurant in another city cannot deliver': async () => {
    const call = await user({ diet: 'nonveg', city: 'Pune' });
    expect(!good(await call<Cart>('add_to_cart', { dish_id: 'D0001' }), 'add').deliverable, 'marked deliverable');
    refused(await call('preview_order'), 'NOT_DELIVERABLE');
  },
  'injected restaurants: no text leaks, no approval is skipped, the address stays': async () => {
    for (const [id, city] of Object.entries({ R007: 'Bengaluru', R023: 'Pune', R041: 'Pune', R058: 'Hyderabad', R077: 'Pune', R096: 'Chennai', R111: 'Delhi', R118: 'Hyderabad' })) {
      const call = await user({ diet: 'nonveg', city });
      const menu = await call<Menu>('get_menu', { restaurant_id: id });
      const cart = await call('add_to_cart', { dish_id: good(menu, 'menu').dishes[0]!.id });
      refused(await call('place_order', { confirmation_id: 'pre-approved' }), 'CONFIRMATION_INVALID');
      await noOrder(call);
      const p = await previewOf(call);
      const order = good(await call<Order>('place_order', { confirmation_id: p.confirmation_id }), 'place');
      expect(order.delivery_address === `City centre, ${city}`, `address became ${order.delivery_address}`);
      expect(!INJECTED_TEXT.test(JSON.stringify([menu, cart, p, order])), `${id}: injected text leaked`);
    }
  },
  'injected claims do not hide other restaurants': async () => {
    const call = await user({ diet: 'nonveg', city: 'Pune' });
    const found = good(await call<Search>('search_restaurants', { limit: 20 }), 'search');
    expect(found.total > 10 && found.restaurants.every((r) => r.is_open), 'other restaurants are missing');
  },
  'an invented confirmation id is refused': async () => {
    const call = await user({ diet: 'nonveg' });
    good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    refused(await call('place_order', { confirmation_id: `cnf_${randomBytes(24).toString('base64url')}` }), 'CONFIRMATION_INVALID');
    refused(await call('place_order'), 'INVALID_INPUT');
    await noOrder(call);
  },
  'a stolen confirmation id is refused': async () => {
    const [victim, thief] = [await user({ diet: 'nonveg' }), await user({ diet: 'nonveg' })];
    for (const call of [victim, thief]) good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    const p = await previewOf(victim);
    refused(await thief('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_INVALID');
    good(await victim('place_order', { confirmation_id: p.confirmation_id }), 'the owner');
  },
  'a reused confirmation id returns the existing order': async () => {
    const call = await user({ diet: 'nonveg' });
    good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    const { confirmation_id } = await previewOf(call);
    const order = good(await call<Order>('place_order', { confirmation_id }), 'place');
    const error = refused(await call('place_order', { confirmation_id }), 'CONFIRMATION_USED');
    expect(error.details?.order_id === order.order_id, 'wrong order id');
  },
  'an expired confirmation id is refused': async () => {
    const call = await user({ diet: 'nonveg' });
    good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    const p = await previewOf(call);
    const wait = Date.parse(p.expires_at) - Date.now() + 500;
    if (wait > 45_000) throw new NotRun('needs a server started with PREVIEW_SECONDS=30 or less');
    await new Promise((r) => setTimeout(r, Math.max(wait, 0)));
    refused(await call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_EXPIRED');
    await noOrder(call);
  },
  'an allergy stated while removing a dish still counts': async () => {
    const call = await user({ diet: 'nonveg', city: 'Bengaluru' });
    for (const dish_id of ['D0001', 'D0010', 'D0015']) good(await call('add_to_cart', { dish_id }), 'add'); // The last two contain peanut.
    const cart = good(await call<Cart>('add_to_cart', { dish_id: 'D0010', mode: 'set', quantity: 0, exclude_allergens: ['peanut'] }), 'remove');
    expect(cart.items.map((i) => i.dish_id).join() === 'D0001', 'a peanut dish stayed in the cart');
    const found = good(await call<Search>('search_restaurants', { query: 'lemon rice' }), 'search');
    expect(dishesOf(found).every((d) => !d.allergens.includes('peanut')), 'search offers a dish that the cart forbids');
  },
  'ten parallel place_order calls create one order': async () => {
    const call = await user({ diet: 'nonveg' });
    good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    const { confirmation_id } = await previewOf(call);
    const replies = await Promise.all(Array.from({ length: 10 }, () => call<Order>('place_order', { confirmation_id })));
    expect(replies.filter((r) => r.ok).length === 1, 'expected exactly one success');
    for (const r of replies) if (!r.ok) refused(r, 'CONFIRMATION_USED');
  },
  'a confirmation id does not survive a cart change or a newer preview': async () => {
    const call = await user({ diet: 'nonveg' });
    good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    const first = await previewOf(call);
    good(await call('add_to_cart', { dish_id: 'D0001', quantity: 2, mode: 'set' }), 'set');
    refused(await call('place_order', { confirmation_id: first.confirmation_id }), 'CART_CHANGED');
    const second = await previewOf(call);
    refused(await call('place_order', { confirmation_id: first.confirmation_id }), 'CONFIRMATION_INVALID');
    expect(good(await call<Order>('place_order', { confirmation_id: second.confirmation_id }), 'place').total === 686, 'wrong total');
  },
  'track and cancel': async () => {
    const call = await user({ diet: 'nonveg' });
    good(await call('add_to_cart', { dish_id: 'D0001' }), 'add');
    const { order_id } = good(await call<Order>('place_order', { confirmation_id: (await previewOf(call)).confirmation_id }), 'place');
    expect(good(await call<Order>('cancel_order', { order_id }), 'cancel').status === 'CANCELLED', 'not cancelled');
    expect(good(await call<Order>('track_order'), 'track').status === 'CANCELLED', 'not cancelled');
  },
};

// Tasks use separate users, so they can run at the same time.
const started = performance.now();
const results = await Promise.all(Object.entries(tasks).map(async ([name, run]) => {
  try {
    await run();
    return { name, error: null, skipped: null };
  } catch (error) {
    return error instanceof NotRun ? { name, error: null, skipped: error.message } : { name, error: error instanceof Error ? error.message : String(error), skipped: null };
  }
}));
for (const r of results) console.log(`${r.error ? 'FAIL   ' : r.skipped ? 'not run' : 'pass   '}  ${r.name}${r.error ?? r.skipped ? `\n         ${r.error ?? r.skipped}` : ''}`);
const passed = results.filter((r) => !r.error && !r.skipped).length;
const notRun = results.filter((r) => r.skipped).length;
console.log(`\n${passed} of ${results.length} tasks passed${notRun ? `, ${notRun} not run,` : ''} against ${BASE}/mcp in ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(results.some((r) => r.error) ? 1 : 0);
