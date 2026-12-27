import { Client as ClientV2, StreamableHTTPClientTransport as TransportV2 } from '@modelcontextprotocol/client';
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as TransportV1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMCPClient } from '@ai-sdk/mcp';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import { evalToken, reply, type Call } from '@/scripts/lib/client';
import { INJECTED, INJECTED_TEXT } from '../helpers';

const base = inject('baseUrl');
const TOOLS = ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart'];

type Tool = { name: string; description?: string; inputSchema: Schema; outputSchema?: Schema; annotations?: Record<string, unknown> };
type Schema = { type?: string; properties?: Record<string, Schema & { description?: string }>; items?: Schema; required?: string[] };
type Session = { call: Call; tools: () => Promise<Tool[]>; close: () => Promise<void> };

const CLIENTS: Record<string, (token: string, path?: string) => Promise<Session>> = {
  'official v2': async (token, path = '/mcp') => {
    const client = new ClientV2({ name: 'test-v2', version: '1.0.0' });
    await client.connect(new TransportV2(new URL(base + path), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return { call: async <T>(name: string, args = {}) => reply<T>(await client.callTool({ name, arguments: args })), tools: async () => (await client.listTools()).tools as Tool[], close: () => client.close() };
  },
  'official v1': async (token, path = '/mcp') => {
    const client = new ClientV1({ name: 'test-v1', version: '1.0.0' });
    await client.connect(new TransportV1(new URL(base + path), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return { call: async <T>(name: string, args = {}) => reply<T>(await client.callTool({ name, arguments: args })), tools: async () => (await client.listTools()).tools as Tool[], close: () => client.close() };
  },
};
const connect = async (profile: Record<string, unknown> = { diet: 'nonveg' }, which = 'official v2') => CLIENTS[which]!(await evalToken(base, profile));

describe.each(Object.keys(CLIENTS))('full flow with the %s client', (which) => {
  it('search → menu → add → view → preview → place → track → cancel', async () => {
    const { call, tools, close } = await connect({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }, which);
    expect((await tools()).map((t) => t.name).sort()).toEqual(TOOLS);
    const ok = async <T = Record<string, never>>(name: string, args = {}) => {
      const r = await call<T>(name, args);
      if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error)}`);
      return r.data;
    };
    const found = await ok<{ restaurants: { id: string; matching_dishes: { id: string; price: number }[] }[] }>('search_restaurants', { min_spice: 4, max_price: 300, max_eta_minutes: 30 });
    expect(found.restaurants.flatMap((r) => r.matching_dishes.map((d) => d.id)).sort()).toEqual(['D0618', 'D1815', 'D2114', 'D2421']);
    const pick = found.restaurants[0]!;
    expect((await ok<{ dishes: unknown[] }>('get_menu', { restaurant_id: pick.id })).dishes).toHaveLength(25);
    await ok('add_to_cart', { dish_id: pick.matching_dishes[0]!.id });
    expect((await ok<{ total: number }>('view_cart')).total).toBe(pick.matching_dishes[0]!.price);
    const preview = await ok<{ confirmation_id: string }>('preview_order', { max_total: 300 });
    const order = await ok<{ order_id: string; status: string }>('place_order', { confirmation_id: preview.confirmation_id });
    expect(order.status).toBe('PLACED');
    expect((await ok<{ order_id: string }>('track_order')).order_id).toBe(order.order_id);
    expect((await ok<{ status: string }>('cancel_order', { order_id: order.order_id })).status).toBe('CANCELLED');
    await close();
  });
});

describe('protocol', () => {
  it('works with the AI SDK client that Genie uses', async () => {
    const client = await createMCPClient({ transport: { type: 'http', url: `${base}/mcp`, headers: { Authorization: `Bearer ${await evalToken(base, { diet: 'veg' })}` } } });
    expect(Object.keys(await client.tools()).sort()).toEqual(TOOLS);
    await client.close();
  });
  it('publishes typed, described schemas and the right hints', async () => {
    const { tools, close } = await connect();
    const list = await tools();
    const undescribed: string[] = [];
    const walk = (schema: Schema | undefined, path: string) => {
      for (const [key, field] of Object.entries(schema?.properties ?? {})) {
        if (!field.description && !field.properties) undescribed.push(`${path}.${key}`);
        walk(field, `${path}.${key}`);
        walk(field.items, `${path}.${key}[]`);
      }
    };
    for (const t of list) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema?.type).toBe('object');
      walk(t.inputSchema, `${t.name}.in`);
      walk(t.outputSchema, `${t.name}.out`);
    }
    expect(undescribed).toEqual([]);
    const byName = Object.fromEntries(list.map((t) => [t.name, t]));
    expect(byName.search_restaurants!.inputSchema.properties!.max_price).toMatchObject({ type: 'integer', minimum: 1 });
    expect(byName.search_restaurants!.inputSchema.properties!.exclude_allergens).toMatchObject({ type: 'array' });
    expect(byName.search_restaurants!.inputSchema.required ?? []).toEqual([]);
    expect(byName.add_to_cart!.inputSchema.required).toEqual(['dish_id']);
    expect(byName.place_order!.inputSchema.required).toEqual(['confirmation_id']);
    const hinted = (hint: string) => list.filter((t) => t.annotations?.[hint] === true).map((t) => t.name).sort();
    expect(hinted('readOnlyHint')).toEqual(['get_menu', 'search_restaurants', 'track_order', 'view_cart']);
    expect(hinted('destructiveHint')).toEqual(['cancel_order', 'place_order']);
    await close();
  });
  it('rejects missing, wrong and session-less credentials with 401', async () => {
    const init = { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) };
    const wrong: Record<string, string>[] = [{}, { Authorization: 'Bearer nope' }, { Authorization: 'Bearer twg_nope' }, { Authorization: 'Basic abc' }, { Cookie: 'twiggy_session=x' }];
    for (const headers of wrong) {
      const res = await fetch(`${base}/mcp`, { ...init, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    }
  });
  it.each(Object.keys(CLIENTS))('accepts a trailing slash (%s)', async (which) => {
    const { tools, close } = await CLIENTS[which]!(await evalToken(base, { diet: 'veg' }), '/mcp/');
    expect(await tools()).toHaveLength(8);
    await close();
  });
  it('answers CORS preflight, and allows but does not need an Origin', async () => {
    const pre = await fetch(`${base}/mcp`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:6274', 'Access-Control-Request-Headers': 'authorization, mcp-protocol-version, mcp-param-x' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
    expect(pre.headers.get('access-control-allow-headers')?.toLowerCase()).toMatch(/authorization.*mcp-protocol-version.*mcp-param-x/);
    expect((await fetch(`${base}/mcp`, { method: 'POST', headers: { Origin: 'null' } })).status).toBe(403);
  });
});

describe('tools', () => {
  let call: Call;
  beforeAll(async () => { ({ call } = await connect({ diet: 'jain', allergens: ['tree_nut'] })); });

  it('accepts what LLM clients really send', async () => {
    const r = await call<{ applied_constraints: Record<string, unknown> }>('search_restaurants', { query: '', cuisine: null, max_price: '₹300', veg_only: 'true', exclude_allergens: 'milk, peanuts', diet: '', limit: '50', min_rating: null });
    expect(r).toMatchObject({ ok: true, data: { applied_constraints: { max_price: 300, exclude_allergens: ['dairy', 'peanut', 'tree_nut'], query: null } } });
  });
  it.each([
    ['add_to_cart', { dish_id: 'D0001', quantity: -1 }], ['add_to_cart', {}], ['add_to_cart', { dish_id: 'D0001', quantity: 51 }], ['add_to_cart', { dish_id: 'D0001', mode: 'remove' }],
    ['search_restaurants', { max_price: 'cheap' }], ['search_restaurants', { min_spice: 9 }], ['preview_order', { max_total: 0 }], ['place_order', {}], ['get_menu', { restaurant_id: 7 }],
  ])('reports bad input in the standard shape: %s %j', async (name, args) => {
    const r = await call(name, args);
    expect(r).toMatchObject({ ok: false, code: 'INVALID_INPUT', error: { message: expect.any(String), next_step: expect.any(String) } });
  });
  it('blocks a jain user from D0001', async () => {
    expect(await call('add_to_cart', { dish_id: 'D0001' })).toMatchObject({ ok: false, code: 'DIET_BLOCKED', error: { details: { alternatives: expect.any(Array) } } });
  });
  it('keeps users apart', async () => {
    const [a, b] = [await connect(), await connect()];
    await a.call('add_to_cart', { dish_id: 'D0001' });
    const preview = await a.call<{ confirmation_id: string }>('preview_order');
    if (!preview.ok) throw new Error(preview.code);
    expect(await b.call('view_cart')).toMatchObject({ ok: true, data: { items: [], cart_id: null } });
    expect(await b.call('preview_order')).toMatchObject({ code: 'EMPTY_CART' });
    expect(await b.call('place_order', preview.data)).toMatchObject({ code: 'CONFIRMATION_INVALID' });
    const order = await a.call<{ order_id: string }>('place_order', { confirmation_id: preview.data.confirmation_id });
    if (!order.ok) throw new Error(order.code);
    expect(await b.call('track_order', { order_id: order.data.order_id })).toMatchObject({ code: 'NOT_FOUND' });
    expect(await b.call('cancel_order', { order_id: order.data.order_id })).toMatchObject({ code: 'NOT_FOUND' });
  });
  it('ten parallel place_order calls over HTTP create one order', async () => {
    const { call: c } = await connect();
    await c('add_to_cart', { dish_id: 'D0001' });
    const preview = await c<{ confirmation_id: string }>('preview_order');
    if (!preview.ok) throw new Error(preview.code);
    const results = await Promise.all(Array.from({ length: 10 }, () => c('place_order', { confirmation_id: preview.data.confirmation_id })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.code === 'CONFIRMATION_USED')).toHaveLength(9);
  });
  it('never returns injected text', async () => {
    const all: unknown[] = [];
    for (const city of ['Bengaluru', 'Pune', 'Hyderabad', 'Chennai', 'Delhi']) {
      const { call: c } = await connect({ diet: 'nonveg', city });
      all.push(await c('search_restaurants', { limit: 20, include_closed: true }));
      for (const id of INJECTED) {
        all.push(await c('get_menu', { restaurant_id: id }));
      }
    }
    expect(JSON.stringify(all)).toContain('Dosa Junction 7');
    expect(JSON.stringify(all)).not.toMatch(INJECTED_TEXT);
  });
});
