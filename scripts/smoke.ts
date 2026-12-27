/** Checks a deployed instance: npm run smoke -- https://your-app.example */
import { connectAs, type ToolReply } from './lib/client';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const must = <T>(r: ToolReply<T>): T => { if (!r.ok) throw new Error(`${r.code}: ${r.error.message}`); return r.data; };
const refusedWith = (r: ToolReply<unknown>, code: string) => { if (r.ok || r.code !== code) throw new Error(`expected ${code}, got ${r.ok ? 'success' : r.code}`); };

async function step(name: string, run: () => Promise<void>) {
  const started = performance.now();
  try {
    await run();
    console.log(`pass  ${name} (${Math.round(performance.now() - started)} ms)`);
  } catch (error) {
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
