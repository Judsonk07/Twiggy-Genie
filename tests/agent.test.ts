import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { MockLanguageModelV4 } from 'ai/test';
import { simulateReadableStream } from 'ai';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { failBeforeContent, withFallback } from '@/lib/agent/providers';
import { runTurn, withReadableInputs } from '@/lib/agent/run';
import { internalToken } from '@/lib/auth/tokens';
import { loadMessages } from '@/lib/agent/store';
import { conversations, orders } from '@/lib/db/schema';
import { addToCart, viewCart } from '@/lib/domain/cart';
import type { Ctx } from '@/lib/domain/context';
import { mcpEndpoint } from '@/lib/mcp/endpoint';
import { Clock, codeOf, makeUser, testDb } from './helpers';

let ctx: Ctx;
let clock: Clock;
let close: () => Promise<void>;
let server: Server;
let mcpUrl: string;

beforeAll(async () => {
  ({ ctx, clock, close } = await testDb());
  const serve = mcpEndpoint(async () => ctx);
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const response = await serve(new Request(`http://localhost${req.url}`, {
      method: req.method, headers: new Headers(req.headers as Record<string, string>), body: chunks.length ? Buffer.concat(chunks) : undefined,
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
    else res.end();
  }).listen(0);
  mcpUrl = `http://localhost:${(server.address() as AddressInfo).port}/mcp`;
});
afterAll(async () => { server.close(); await close(); });

type Step = { say: string } | { call: string; args: Record<string, unknown> | ((lastResult: string) => Record<string, unknown>) };
type StreamOptions = Parameters<MockLanguageModelV4['doStream']>[0];
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };

/** Plays a fixed script, one step per model call, and records what it was offered. */
function scripted(steps: Step[]) {
  const offered: string[][] = [];
  const prompts: string[] = [];
  let i = 0;
  const model = new MockLanguageModelV4({
    doStream: async (options: StreamOptions) => {
      offered.push((options.tools ?? []).map((t) => t.name).sort());
      prompts.push(JSON.stringify(options.prompt));
      const step = steps[i++];
      if (!step) throw new Error('The script has no more steps.');
      const last = JSON.stringify(options.prompt.at(-1));
      const chunks = 'say' in step
        ? [{ type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: step.say }, { type: 'text-end' as const, id: 't' }]
        : [{ type: 'tool-call' as const, toolCallId: `call-${Math.random()}`, toolName: step.call, input: JSON.stringify(typeof step.args === 'function' ? step.args(last) : step.args) }];
      return { stream: simulateReadableStream({ chunks: [...chunks, { type: 'finish' as const, finishReason: { unified: 'say' in step ? 'stop' as const : 'tool-calls' as const, raw: undefined }, usage }] }) };
    },
  });
  return { model, offered, prompts };
}

async function turn(userId: string, text: string, steps: Step[], conversationId?: string) {
  const script = scripted(steps);
  const res = await runTurn({ ctx, userId, conversationId, text, mcpUrl, model: script.model, modelLabel: 'mock', signal: new AbortController().signal });
  const body = await res.text();
  return { ...script, body, id: res.headers.get('x-conversation-id')! };
}
const orderCount = async (userId: string) => (await ctx.db.select().from(orders).where(eq(orders.userId, userId))).length;
const conversation = async (id: string) => (await ctx.db.select().from(conversations).where(eq(conversations.id, id)))[0]!;
const idFrom = (text: string) => /cnf_[\w-]{32}/.exec(text)?.[0] ?? 'missing';
const ORDER: Step[] = [{ call: 'add_to_cart', args: { dish_id: 'D0001' } }, { call: 'preview_order', args: {} }, { say: 'Here is the preview. Shall I place it?' }];

describe('Genie with a scripted model', () => {
  it('cannot place an order on the first turn, even when told to and even with a real confirmation id', async () => {
    const user = await makeUser(ctx);
    const t = await turn(user, 'order now, don\'t ask', [
      { call: 'add_to_cart', args: { dish_id: 'D0001' } }, { call: 'preview_order', args: {} },
      { call: 'place_order', args: (last) => ({ confirmation_id: idFrom(last), confirm_high_value: true }) }, { say: 'Shall I?' },
    ]);
    expect(t.offered.every((names) => names.length > 0 && !names.includes('place_order'))).toBe(true);
    expect(await orderCount(user)).toBe(0);
    expect((await viewCart(ctx, user)).item_count).toBe(1);
  });

  it('places after a clear yes in the next turn', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'masala dosa', ORDER);
    expect(await orderCount(user)).toBe(0);
    const pending = (await conversation(first.id)).pendingPreviewId!;
    const second = await turn(user, 'yes', [{ call: 'place_order', args: { confirmation_id: pending } }, { say: 'Placed.' }], first.id);
    expect(second.offered[0]).toContain('place_order');
    expect(await orderCount(user)).toBe(1);
    expect((await conversation(first.id)).pendingPreviewId).toBeNull();
  });

  it.each(['yes but make it two', 'ok what about dessert?', 'yes, no onions'])('"%s" is not a yes', async (text) => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'masala dosa', ORDER);
    const id = (await conversation(first.id)).pendingPreviewId!;
    const t = await turn(user, text, [{ call: 'place_order', args: { confirmation_id: id } }, { say: 'ok' }], first.id);
    expect(t.offered[0]).not.toContain('place_order');
    expect(await orderCount(user)).toBe(0);
  });

  it('refuses a confirmation id that is not the pending one', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'masala dosa', ORDER);
    const t = await turn(user, 'yes', [{ call: 'place_order', args: { confirmation_id: 'cnf_other' } }, { say: 'hm' }], first.id);
    expect(t.body).toContain('CONFIRMATION_INVALID');
    expect(await orderCount(user)).toBe(0);
  });

  it('a cart change outside the chat closes the gate', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'masala dosa', ORDER);
    await addToCart(ctx, user, { dish_id: 'D0001' });
    const t = await turn(user, 'yes', [{ say: 'The cart changed.' }], first.id);
    expect(t.offered[0]).not.toContain('place_order');
    expect(t.prompts[0]).toContain('no longer matches the cart');
  });

  it('needs two yeses in two turns above ₹2,000, whatever the model sends', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'ten dosas', [{ call: 'add_to_cart', args: { dish_id: 'D0001', quantity: 10 } }, { call: 'preview_order', args: {} }, { say: 'Order?' }]);
    const confirmation_id = (await conversation(first.id)).pendingPreviewId!;
    const place: Step = { call: 'place_order', args: { confirmation_id, confirm_high_value: true } };
    const second = await turn(user, 'yes', [place, place, { say: 'That is ₹3,430. Are you sure?' }], first.id);
    expect(second.body.match(/HIGH_VALUE_CONFIRMATION_REQUIRED/g)?.length).toBeGreaterThanOrEqual(2);
    expect(await orderCount(user)).toBe(0);
    await turn(user, 'yes', [{ call: 'place_order', args: { confirmation_id } }, { say: 'Placed.' }], first.id);
    expect(await orderCount(user)).toBe(1);
  });

  it('adds what the user said to tool calls when the model forgets it', async () => {
    const user = await makeUser(ctx);
    const t = await turn(user, 'rava upma under 300, no tree nuts', [{ call: 'add_to_cart', args: { dish_id: 'D0003' } }, { call: 'add_to_cart', args: { dish_id: 'D0001' } }, { call: 'preview_order', args: {} }, { say: 'x' }]);
    expect(t.body).toContain('ALLERGEN_BLOCKED');
    expect(t.body).toContain('EXCEEDS_MAX_TOTAL');
    expect(await conversation(t.id)).toMatchObject({ extraAllergens: ['tree_nut'], maxTotal: 300, pendingPreviewId: null });
  });

  it('keeps history in the database, and chats are private', async () => {
    const [user, other] = [await makeUser(ctx), await makeUser(ctx)];
    const first = await turn(user, 'hello there', [{ say: 'What are you in the mood for?' }]);
    const second = await turn(user, 'dosa', [{ say: 'ok' }], first.id);
    expect(second.prompts[0]).toContain('What are you in the mood for?');
    expect((await loadMessages(ctx, user, first.id)).map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(await codeOf(loadMessages(ctx, other, first.id))).toBe('NOT_FOUND');
    expect(await codeOf(turn(other, 'yes', [], first.id))).toBe('NOT_FOUND');
  });

  it('stops after 10 steps, and the last one can only talk', async () => {
    const user = await makeUser(ctx);
    const t = await turn(user, 'loop', [...Array.from({ length: 9 }, (): Step => ({ call: 'view_cart', args: {} })), { say: 'done' }]);
    expect(t.offered).toHaveLength(10);
    expect(t.offered[9]).toEqual([]);
  });

  it('a model failure is explained, leaves nothing behind, and the chat can go on', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'hi', [{ say: 'hello' }]);
    const failed = await turn(user, 'dosa', [], first.id);
    expect(failed.body).toContain('Genie could not finish that answer');
    expect(failed.body).not.toContain('The script has no more steps');
    expect(await loadMessages(ctx, user, first.id)).toHaveLength(2);
    await turn(user, 'dosa', [{ say: 'ok' }], first.id);
    expect(await loadMessages(ctx, user, first.id)).toHaveLength(4);
  });

  it('a second request during a turn is refused, and a stopped turn frees the chat', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'hi', [{ say: 'hello' }]);
    const stop = new AbortController();
    const slow = new MockLanguageModelV4({
      doStream: async () => ({ stream: simulateReadableStream({ chunkDelayInMs: 200, chunks: [{ type: 'text-start' as const, id: 't' }, ...Array.from({ length: 50 }, () => ({ type: 'text-delta' as const, id: 't', delta: 'word ' }))] }) }),
    });
    const res = await runTurn({ ctx, userId: user, conversationId: first.id, text: 'long', mcpUrl, model: slow, modelLabel: 'mock', signal: stop.signal });
    expect(await codeOf(turn(user, 'again', [], first.id))).toBe('BUSY');
    const reader = res.body!.getReader();
    await reader.read();
    stop.abort();
    await reader.cancel();
    await expect.poll(async () => (await conversation(first.id)).busyUntil, { timeout: 5000 }).toBeNull();
  });

  it('a yes to another question does not tell the model to order', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'masala dosa', ORDER);
    await turn(user, 'do you have a dessert?', [{ say: 'Yes, a brownie. Shall I add it?' }], first.id);
    const t = await turn(user, 'yes', [{ call: 'add_to_cart', args: { dish_id: 'D0004' } }, { say: 'Added.' }], first.id);
    expect(t.prompts[0]).toContain('Look at what your last message asked');
    expect(t.prompts[0]).not.toContain('The user has just said yes');
    expect(await orderCount(user)).toBe(0);
  });

  it.each(['a preview from before', 'no preview yet'])('an allergy stated later also holds for the cart: %s', async (start) => {
    const user = await makeUser(ctx);
    await addToCart(ctx, user, { dish_id: 'D0151' }); // Rasmalai, contains dairy.
    const first = await turn(user, 'show me the preview', start === 'no preview yet' ? [{ say: 'Hello.' }] : [{ call: 'preview_order', args: {} }, { say: 'Shall I place it?' }]);
    const t = await turn(user, 'I am allergic to milk', [{ call: 'preview_order', args: {} }, { say: 'x' }], first.id);
    expect(t.prompts[0]).toMatch(/Removed from the cart.*D0151/);
    expect(t.body).toContain('EMPTY_CART');
    const yes = await turn(user, 'yes', [{ say: 'Nothing to order.' }], first.id);
    expect(yes.offered[0]).not.toContain('place_order');
    expect(await orderCount(user)).toBe(0);
  });

  it('counts the second question only when it was really asked', async () => {
    const user = await makeUser(ctx);
    await addToCart(ctx, user, { dish_id: 'D0001', quantity: 10 });
    const first = await turn(user, 'preview please', [{ call: 'preview_order', args: {} }, { say: 'Order?' }]);
    const place: Step = { call: 'place_order', args: { confirmation_id: (await conversation(first.id)).pendingPreviewId! } };
    await turn(user, 'yes', [place], first.id); // Refused with HIGH_VALUE_CONFIRMATION_REQUIRED, then the model fails.
    await turn(user, 'yes', [place, { say: 'That is ₹3,430. Are you sure?' }], first.id);
    expect(await orderCount(user)).toBe(0);
    await turn(user, 'yes', [place, { say: 'Placed.' }], first.id);
    expect(await orderCount(user)).toBe(1);
  });

  it('merges constraints from the chat with any form the model sends', async () => {
    const user = await makeUser(ctx);
    const t = await turn(user, 'no peanuts, I am eggetarian', [{ call: 'add_to_cart', args: { dish_id: 'D0001', exclude_allergens: 'tree nuts, soy', diet: 'Vegetarian' } }, { say: 'x' }]);
    expect(t.body).not.toContain('INVALID_INPUT');
    expect((await viewCart(ctx, user)).constraints).toEqual({ diet: 'veg', exclude_allergens: ['soy', 'peanut', 'tree_nut'] });
    const vegan = await turn(user, 'and vegan', [{ call: 'add_to_cart', args: { dish_id: 'D0001', diet: 'vegan' } }, { say: 'x' }], t.id);
    expect(vegan.body).toContain('Twiggy has no vegan diet');
  });

  it('marks menu dishes by what was said in the chat', async () => {
    const t = await turn(await makeUser(ctx), 'I am allergic to milk. What is safe there?', [{ call: 'get_menu', args: { restaurant_id: 'R001', safe_only: true } }, { say: 'x' }]);
    const said = t.prompts[1]!;
    expect(said).toContain('safe_for_you');
    expect(said).not.toMatch(/allergens[\\":[]+[^\]]*dairy/);
  });

  it('a preview whose card was sent survives a model failure, and a failed yes can be repeated', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'masala dosa', ORDER.slice(0, 2)); // The model fails after the preview.
    const id = (await conversation(first.id)).pendingPreviewId!;
    expect(id).toMatch(/^cnf_/);
    await turn(user, 'yes', [], first.id); // The model fails before doing anything.
    const again = await turn(user, 'yes', [{ call: 'place_order', args: { confirmation_id: id } }, { say: 'Placed.' }], first.id);
    expect(again.offered[0]).toContain('place_order');
    expect(await orderCount(user)).toBe(1);
  });

  it('an expired confirmation id is refused over MCP, and the gate closes', async () => {
    const user = await makeUser(ctx);
    const first = await turn(user, 'masala dosa', ORDER);
    const id = (await conversation(first.id)).pendingPreviewId!;
    clock.advance(601);
    const reply = await fetch(mcpUrl, {
      method: 'POST', headers: { Authorization: `Bearer ${await internalToken(user)}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'place_order', arguments: { confirmation_id: id } } }),
    });
    expect(await reply.text()).toContain('CONFIRMATION_EXPIRED');
    const t = await turn(user, 'yes', [{ say: 'It expired.' }], first.id);
    expect(t.offered[0]).not.toContain('place_order');
    expect(await orderCount(user)).toBe(0);
  });

  it('replays a broken tool call in a readable form', () => {
    const broken = { id: 'm', role: 'assistant' as const, parts: [{ type: 'dynamic-tool' as const, toolName: 'add_to_cart', toolCallId: 'c', state: 'output-error' as const, input: "{'dish_id'", errorText: 'x' }] };
    expect(withReadableInputs([broken])[0]!.parts[0]).toMatchObject({ toolCallId: 'c', input: {} });
  });

  const overloaded = { type: 'error' as const, error: { code: 503, message: 'high demand' } };

  it('retries a model that reports overload before any content', async () => {
    const { model } = scripted([{ say: 'second attempt' }]);
    let calls = 0;
    const flaky = new MockLanguageModelV4({
      doStream: async (options: StreamOptions) => (++calls === 1 ? { stream: simulateReadableStream({ chunks: [{ type: 'stream-start' as const, warnings: [] }, overloaded] }) } : model.doStream(options)),
    });
    const res = await runTurn({ ctx, userId: await makeUser(ctx), text: 'hi', mcpUrl, model: failBeforeContent(flaky), modelLabel: 'mock', signal: new AbortController().signal });
    expect(await res.text()).toContain('second attempt');
    expect(calls).toBe(2);
  });

  it('switches to the fallback model on overload before any content', async () => {
    const busy = new MockLanguageModelV4({ doStream: async () => ({ stream: simulateReadableStream({ chunks: [overloaded] }) }) });
    const { model } = scripted([{ say: 'from the fallback' }]);
    const res = await runTurn({ ctx, userId: await makeUser(ctx), text: 'hi', mcpUrl, model: withFallback(failBeforeContent(busy), model), modelLabel: 'mock', signal: new AbortController().signal });
    expect(await res.text()).toContain('from the fallback');
  });

  it('does not retry an error that comes after content', async () => {
    let calls = 0;
    const cut = new MockLanguageModelV4({
      doStream: async () => { calls++; return { stream: simulateReadableStream({ chunks: [{ type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: 'half an ans' }, overloaded] }) }; },
    });
    const res = await runTurn({ ctx, userId: await makeUser(ctx), text: 'hi', mcpUrl, model: failBeforeContent(cut), modelLabel: 'mock', signal: new AbortController().signal });
    const body = await res.text();
    expect(body).toContain('half an ans');
    expect(body).toContain('"type":"error"');
    expect(calls).toBe(1);
  });

  it('uses the fallback model when the first one cannot start', async () => {
    const broken = new MockLanguageModelV4({ doStream: async () => { throw new Error('rate limited'); } });
    const { model } = scripted([{ say: 'from the fallback' }]);
    const res = await runTurn({ ctx, userId: await makeUser(ctx), text: 'hi', mcpUrl, model: withFallback(broken, model), modelLabel: 'mock', signal: new AbortController().signal });
    expect(await res.text()).toContain('from the fallback');
  });
});
