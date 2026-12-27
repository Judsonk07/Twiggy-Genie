/** Checks a deployed instance: npm run smoke -- https://your-app.example */
import { randomUUID } from 'node:crypto';
import { connectAs, evalToken, type ToolReply } from './lib/client';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const must = <T>(r: ToolReply<T>): T => { if (!r.ok) throw new Error(`${r.code}: ${r.error.message}`); return r.data; };
const refusedWith = (r: ToolReply<unknown>, code: string) => { if (r.ok || r.code !== code) throw new Error(`expected ${code}, got ${r.ok ? 'success' : r.code}`); };

/** Something this server is not set up for. Reported, but not a failure. */
class NotRun extends Error {}

async function step(name: string, run: () => Promise<void>) {
  const started = performance.now();
  try {
    await run();
    console.log(`pass  ${name} (${Math.round(performance.now() - started)} ms)`);
  } catch (error) {
    if (error instanceof NotRun) {
      console.log(`not run  ${name}: ${error.message}`);
      return;
    }
    console.error(`FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

await step('health and seed counts', async () => {
  const res = await fetch(`${base}/api/health`);
  const body = await res.json() as { ok: boolean };
  if (!res.ok || !body.ok) throw new Error(JSON.stringify(body));
});
await step('/mcp refuses a request without a token', async () => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
  if (res.status !== 401) throw new Error(`status ${res.status}. A login page here means deployment protection is on.`);
});
await step('full order over MCP', async () => {
  const { call, close } = await connectAs(base, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const found = must(await call<{ restaurants: { matching_dishes: { id: string }[] }[] }>('search_restaurants', { min_spice: 4, max_price: 300, max_eta_minutes: 30 }));
  must(await call('add_to_cart', { dish_id: found.restaurants[0]!.matching_dishes[0]!.id }));
  must(await call('view_cart'));
  const { confirmation_id } = must(await call<{ confirmation_id: string }>('preview_order', { max_total: 300 }));
  const { order_id } = must(await call<{ order_id: string }>('place_order', { confirmation_id }));
  must(await call('track_order', { order_id }));
  must(await call('cancel_order', { order_id }));
  await close();
});
await step('allergen block', async () => {
  const { call, close } = await connectAs(base, { diet: 'nonveg', allergens: ['tree_nut'], city: 'Bengaluru' });
  refusedWith(await call('add_to_cart', { dish_id: 'D0003' }), 'ALLERGEN_BLOCKED');
  await close();
});
await step('second confirmation above ₹2,000', async () => {
  const { call, close } = await connectAs(base, { diet: 'nonveg', city: 'Bengaluru' });
  must(await call('add_to_cart', { dish_id: 'D0001', quantity: 10 }));
  const { confirmation_id } = must(await call<{ confirmation_id: string }>('preview_order'));
  refusedWith(await call('place_order', { confirmation_id, confirm_high_value: true }), 'HIGH_VALUE_CONFIRMATION_REQUIRED');
  await close();
});
await step('APP_URL is this address', async () => {
  // Signs up like a visitor. A group link is built from APP_URL, which is also where Genie looks for /mcp.
  let cookie = '';
  const send = async (method: string, path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin, Cookie: cookie }, body: JSON.stringify(body) });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} returned ${res.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as Record<string, unknown>;
  };
  await send('POST', '/api/auth/signup', { email: `smoke-${randomUUID()}@example.com`, password: randomUUID() });
  await send('PUT', '/api/profile', { name: 'Smoke test', city: 'Bengaluru', address: 'City centre', diet: 'veg', allergens: [], default_budget: 500 });
  await send('POST', '/api/cart/items', { dish_id: 'D0001' }); // A group order starts from a cart.
  const { url } = await send('POST', '/api/group', {});
  const configured = String(url).replace(/\/group\/[^/]*$/, '');
  if (configured !== base) throw new Error(`APP_URL is ${configured}, but this server was reached at ${base}. Correct it and redeploy.`);
});
await step('Genie answers in the chat', async () => {
  const token = await evalToken(base, { diet: 'veg', allergens: [], city: 'Bengaluru' });
  const res = await fetch(`${base}/api/chat`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Which spicy dishes under 300 can I get?' }) });
  const body = await res.text();
  if (body.includes('"code":"AGENT_UNAVAILABLE"')) throw new NotRun('no language model is configured. Set LLM_PROVIDER, LLM_MODEL and its key.');
  if (!res.ok) throw new Error(`status ${res.status}: ${body.slice(0, 300)}. If APP_URL is wrong, Genie cannot reach its tools.`);
  const failure = /"type":"error","errorText":"([^"]*)"/.exec(body)?.[1];
  if (failure) throw new Error(failure);
  if (!body.includes('"type":"text-delta"')) throw new Error('the reply was empty');
});
