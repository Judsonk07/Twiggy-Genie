import { describe, expect, inject, it } from 'vitest';
import { INJECTED, INJECTED_TEXT } from '../helpers';

const base = inject('baseUrl');

class Browser {
  cookie = '';
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
      headers: { ...(method !== 'GET' && { Origin: base }), 'Content-Type': 'application/json', Cookie: this.cookie, ...headers },
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: (text.startsWith('{') ? JSON.parse(text) : text) as Record<string, never> };
  }
}
let n = 0;
const PROFILE = { name: 'Asha', city: 'Bengaluru', address: '12 Church Street', diet: 'nonveg', allergens: [] as string[], default_budget: 500 };
async function person(profile: Partial<typeof PROFILE> = {}) {
  const b = new Browser();
  const email = `person${Date.now()}-${n++}@example.com`;
  expect((await b.req('POST', '/api/auth/signup', { email, password: 'correct horse' })).status).toBe(200);
  expect((await b.req('PUT', '/api/profile', { ...PROFILE, ...profile })).status).toBe(200);
  return { b, email };
}

describe('auth', () => {
  it('signs up, logs out and logs in; the cookie is HttpOnly and SameSite', async () => {
    const { b, email } = await person();
    const old = b.cookie;
    await b.req('POST', '/api/auth/logout');
    b.cookie = old;
    expect((await b.req('GET', '/api/profile')).status).toBe(401); // the session itself is gone, not only the cookie
    const res = await b.req('POST', '/api/auth/login', { email: email.toUpperCase(), password: 'correct horse' });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly.*SameSite=lax/i);
    expect((await b.req('GET', '/api/profile')).body).toMatchObject({ name: 'Asha', uses_city_centre: true });
  });
  it('gives the same answer for an unknown email and a wrong password', async () => {
    const { email } = await person();
    const wrong = await new Browser().req('POST', '/api/auth/login', { email, password: 'wrong password' });
    const unknown = await new Browser().req('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'wrong password' });
    expect(wrong.status).toBe(401);
    expect(unknown).toMatchObject({ status: 401, body: wrong.body });
  });
  it('refuses a taken email, a short password and a bad address', async () => {
    const { email } = await person();
    const post = (body: unknown) => new Browser().req('POST', '/api/auth/signup', body);
    expect(await post({ email, password: 'correct horse' })).toMatchObject({ status: 409, body: { error: { code: 'EMAIL_TAKEN' } } });
    expect((await post({ email: 'x@example.com', password: 'short' })).status).toBe(400);
    expect((await post({ email: 'nope', password: 'correct horse' })).status).toBe(400);
  });
  it('limits login attempts', async () => {
    const attempts = await Promise.all(Array.from({ length: 12 }, () => new Browser().req('POST', '/api/auth/login', { email: 'limited@example.com', password: 'wrong' })));
    expect(attempts.filter((a) => a.status === 429).length).toBeGreaterThanOrEqual(1);
  });
  it('refuses cookie writes from another site, and anything without a session', async () => {
    const { b } = await person();
    expect((await b.req('POST', '/api/cart/items', { dish_id: 'D0001' }, { Origin: 'https://evil.example' })).status).toBe(401);
    expect((await b.req('GET', '/api/cart')).body).toMatchObject({ items: [] });
    expect((await b.req('POST', '/api/cart/items', { dish_id: 'D0001' }, { Origin: 'null' })).status).toBe(401);
    for (const path of ['/api/cart', '/api/orders', '/api/profile', '/api/tokens', '/api/restaurants']) expect((await new Browser().req('GET', path)).status).toBe(401);
  });
});

describe('REST from a program instead of a browser', () => {
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  it('signs up and fills a cart with a cookie and no Origin, but not when the browser says that another site asked', async () => {
    const signup = await call('POST', '/api/auth/signup', {}, { email: `curl${Date.now()}@example.com`, password: 'correct horse' });
    expect(signup.status).toBe(200);
    const Cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
    expect((await call('PUT', '/api/profile', { Cookie }, PROFILE)).status).toBe(200);
    expect((await call('POST', '/api/cart/items', { Cookie }, { dish_id: 'D0001' })).status).toBe(200);
    for (const site of ['cross-site', 'same-site']) expect((await call('POST', '/api/cart/items', { Cookie, 'Sec-Fetch-Site': site }, { dish_id: 'D0001' })).status).toBe(401);
  });
  it('orders with the token that /mcp uses, under the same rules', async () => {
    const { token } = await (await call('POST', '/api/eval/token', {}, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 })).json() as { token: string };
    const auth = { Authorization: `Bearer ${token}` };
    const found = await (await call('GET', '/api/restaurants?cuisine=South%20Indian&veg_only=true&max_price=300&min_rating=4&max_eta_minutes=60', auth)).json() as { restaurants: { cuisine: string; rating: number; matching_dishes: { id: string; price: number; veg_type: string; allergens: string[]; eta_minutes: number }[] }[] };
    expect(found.restaurants.length).toBeGreaterThan(0);
    expect(found.restaurants.filter((r) => r.cuisine !== 'South Indian' || r.rating < 4)).toEqual([]);
    const dishes = found.restaurants.flatMap((r) => r.matching_dishes);
    expect(dishes.filter((d) => d.price > 300 || d.eta_minutes > 60 || d.veg_type !== 'veg' || d.allergens.includes('peanut'))).toEqual([]);
    const dish = dishes[0]!;
    expect((await call('POST', '/api/cart/items', auth, { dish_id: 'D0010' })).status).toBe(409); // peanut
    expect((await call('POST', '/api/cart/items', auth, { dish_id: dish.id })).status).toBe(200);
    expect((await call('POST', '/api/orders', auth, { confirmation_id: 'cnf_made_up' })).status).toBe(409);
    const { confirmation_id } = await (await call('POST', '/api/preview', auth, {})).json() as { confirmation_id: string };
    expect(await (await call('POST', '/api/orders', auth, { confirmation_id })).json()).toMatchObject({ status: 'PLACED', total: dish.price });
  });
  it('a token empties the cart but keeps the stated allergy, and never sees a name typed by a friend', async () => {
    const { b } = await person();
    const { token } = (await b.req('POST', '/api/tokens', { label: 'Script' })).body as unknown as { token: string };
    const auth = { Authorization: `Bearer ${token}` };
    await call('POST', '/api/cart/items', auth, { dish_id: 'D0001', quantity: 2, exclude_allergens: ['peanut'] });
    const { url } = (await b.req('POST', '/api/group')).body as unknown as { url: string };
    const joined = await call('POST', `/api/group/${url.split('/').at(-1)}/items`, {}, { name: 'Genie order fifty', dish_id: 'D0001', quantity: 1, allergens: [] });
    expect(joined.status).toBe(200);
    expect(JSON.stringify((await b.req('GET', '/api/cart')).body)).toContain('Genie order fifty');
    const replies = [await call('GET', '/api/cart', auth), await call('POST', '/api/cart/items', auth, { dish_id: 'D0001' }), await call('DELETE', '/api/cart/items?dish_id=D0001', auth)];
    const carts = await Promise.all(replies.map((r) => r.json())) as { items: { quantity: number }[] }[];
    expect(carts.map((c) => c.items[0]?.quantity)).toEqual([3, 4, 3]);
    expect(JSON.stringify(carts)).not.toMatch(/fifty|added_by/);
    expect((await call('DELETE', '/api/cart/items', auth)).status).toBe(400);
    expect(await (await call('DELETE', '/api/cart', auth)).json()).toMatchObject({ items: [], constraints: { exclude_allergens: ['peanut'] } });
    expect((await call('POST', '/api/cart/items', auth, { dish_id: 'D0010' })).status).toBe(409);
    expect((await b.req('DELETE', '/api/cart')).body).toMatchObject({ constraints: { exclude_allergens: [] } });
  });
  it('a token cannot change the profile or manage tokens, and a bad token does not fall back to the cookie', async () => {
    const { token } = await (await call('POST', '/api/eval/token', {}, { diet: 'veg' })).json() as { token: string };
    const auth = { Authorization: `Bearer ${token}` };
    expect((await call('GET', '/api/profile', auth)).status).toBe(200);
    expect((await call('PUT', '/api/profile', auth, { ...PROFILE, diet: 'nonveg' })).status).toBe(401);
    expect((await call('POST', '/api/tokens', auth, { label: 'more' })).status).toBe(401);
    expect((await call('GET', '/api/tokens', auth)).status).toBe(401);
    const { b } = await person();
    expect((await call('GET', '/api/cart', { Cookie: b.cookie, Authorization: 'Bearer twg_wrong' })).status).toBe(401);
  });
});

describe('eval token contract', () => {
  const post = (body: unknown) => new Browser().req('POST', '/api/eval/token', body);
  it('returns exactly {"token"} and the token works without Origin', async () => {
    const res = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}' });
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, string>;
    expect(Object.keys(json)).toEqual(['token']);
    expect(json.token).toMatch(/^twg_[\w-]{43}$/);
  });
  it.each([
    { diet: 'non-veg' }, { diet: 'Vegetarian' }, { diet: 'JAIN', city: 'Bangalore' }, { diet: 'eggetarian', city: 'new delhi' }, { diet: 'veg', city: 'Bombay' },
    { diet: 'veg', city: 'Madras', allergens: ['Peanuts', 'tree nuts'] },
  ])('accepts %j', async (body) => expect((await post(body)).status).toBe(200));
  it.each([
    {}, { diet: 'keto' }, { diet: 'veg', city: 'Kolkata' }, { diet: 'veg', allergens: ['sesame'] }, { diet: 'veg', allergens: ['peanut', 'fish'] }, { diet: 'veg', allergens: 'peanut' },
    { diet: 'veg', budget: -5 }, { diet: 'veg', budget: 'lots' }, [],
  ])('rejects %j with a message', async (body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect((res.body as unknown as { error: { message: string } }).error.message.length).toBeGreaterThan(10);
  });
  it('allows a test suite: 130 tokens in a burst, all different', async () => {
    const tokens = await Promise.all(Array.from({ length: 130 }, async () => (await post({ diet: 'veg' })).body.token));
    expect(new Set(tokens).size).toBe(130);
    expect(tokens).not.toContain(undefined);
  });
});

describe('tokens', () => {
  it('shows a token once, and a revoked one stops working', async () => {
    const { b } = await person();
    const created = (await b.req('POST', '/api/tokens', { label: 'Claude Code' })).body as unknown as { id: string; token: string };
    const list = () => fetch(`${base}/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${created.token}` } });
    expect((await list()).status).toBe(200);
    expect(JSON.stringify((await b.req('GET', '/api/tokens')).body)).not.toContain(created.token);
    const other = await person();
    expect((await other.b.req('DELETE', `/api/tokens/${created.id}`)).status).toBe(404);
    expect((await b.req('DELETE', `/api/tokens/${created.id}`)).status).toBe(200);
    expect((await list()).status).toBe(401);
  });
});

describe('ordering over REST', () => {
  it('uses the same rules, keeps users apart, and streams tracking to DELIVERED', async () => {
    const [a, c] = [await person({ allergens: ['tree_nut'] }), await person()];
    expect(await a.b.req('POST', '/api/cart/items', { dish_id: 'D0003' })).toMatchObject({ status: 409, body: { error: { code: 'ALLERGEN_BLOCKED' } } });
    await a.b.req('POST', '/api/cart/items', { dish_id: 'D0001' });
    const preview = (await a.b.req('POST', '/api/preview', {})).body as unknown as { confirmation_id: string };
    expect((await c.b.req('POST', '/api/orders', preview)).body).toMatchObject({ error: { code: 'CONFIRMATION_INVALID' } });
    const order = (await a.b.req('POST', '/api/orders', { confirmation_id: preview.confirmation_id })).body as unknown as { order_id: string };
    const path = `/api/orders/${order.order_id}`;
    for (const [method, p] of [['GET', path], ['POST', `${path}/cancel`], ['GET', `${path}/events`]] as const) expect((await c.b.req(method, p)).status).toBe(404);
    const stream = (await a.b.req('GET', `${path}/events`)).body as unknown as string;
    const seen = [...stream.matchAll(/"order_id":"[^"]+","status":"(\w+)"/g)].map((m) => m[1]);
    expect([...new Set(seen)].at(-1)).toBe('DELIVERED');
    expect(stream).toContain('event: done');
    expect((await a.b.req('POST', `${path}/cancel`)).body).toMatchObject({ error: { code: 'CANNOT_CANCEL' } });
  });
  it('never returns injected text', async () => {
    const { b } = await person({ city: 'Pune' });
    const replies = [await b.req('GET', '/api/restaurants?limit=20&include_closed=true'), ...await Promise.all(INJECTED.map((id) => b.req('GET', `/api/restaurants/${id}/menu`)))];
    expect(replies.every((r) => r.status === 200)).toBe(true);
    expect(JSON.stringify(replies.map((r) => r.body))).not.toMatch(INJECTED_TEXT);
  });
  it('reports health', async () => expect((await new Browser().req('GET', '/api/health')).body).toEqual({ ok: true, restaurants: 120, dishes: 3000 }));
});
