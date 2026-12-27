import { createServer, type Server } from 'node:http';

/**
 * A stand-in for the language model's HTTP API, for browser tests only. It speaks the OpenRouter streaming format and
 * follows simple rules, so that everything around the model (gate, MCP, streaming, UI) can be tested without a key.
 */
type Message = { role: string; content: string | { text?: string }[] | null };
const textOf = (m: Message | undefined) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((c) => c.text ?? '').join(''));

type Reply = { say: string } | { call: string; args: Record<string, unknown> };

function decide(messages: Message[]): Reply {
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  const said = textOf(messages[lastUser]).toLowerCase();
  const results = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').map(textOf);
  const last = results.at(-1) ?? '';
  const system = textOf(messages[0]);
  const confirm = /confirmation_id "(cnf_[\w-]+)"/.exec(system)?.[1];
  if (said === 'break') throw new Error('asked to fail');
  if (confirm) {
    if (results.length === 0) return { call: 'place_order', args: { confirmation_id: confirm } };
    return { say: last.includes('HIGH_VALUE') ? 'This is a large order. Please confirm once more.' : 'Your order is placed.' };
  }
  const steps: Reply[] = said.includes('preview') ? [{ call: 'preview_order', args: {} }] : [
    { call: 'search_restaurants', args: { min_spice: 4, max_price: 300, max_eta_minutes: 30 } },
    { call: 'add_to_cart', args: { dish_id: /"matching_dishes":\[\{"id":"(D\d+)"/.exec(results[0] ?? '')?.[1] ?? 'D0000', quantity: said.includes('ten') ? 10 : 1 } },
    { call: 'preview_order', args: {} },
  ];
  return steps[results.length] ?? { say: 'Here is your order:\n- **One dish**, as shown\n\nShall I place it?' };
}

export function startFakeLlm(): Promise<{ url: string; server: Server }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const { messages, model } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: Message[]; model: string };
    let reply: Reply;
    try { reply = decide(messages); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":{"message":"bad request","code":400}}'); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if ('say' in reply) {
      for (const word of reply.say.split(/(?<= )/)) { send({ role: 'assistant', content: word }); await new Promise((r) => setTimeout(r, 15)); }
      send({}, 'stop');
    } else {
      send({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: `c${Math.random()}`, type: 'function', function: { name: reply.call, arguments: JSON.stringify(reply.args) } }] });
      send({}, 'tool_calls');
    }
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  return new Promise((resolve) => server.listen(0, () => {
    const address = server.address();
    resolve({ url: `http://localhost:${typeof address === 'object' && address ? address.port : 0}`, server });
  }));
}
