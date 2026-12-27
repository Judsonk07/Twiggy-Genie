/** Runs the sample intents through the real Genie on a running server and scores them from the database and the tool calls. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { ChatMessage } from '@/lib/agent/store';
import { connect, evalToken } from './lib/client';
import { offersAlternative, previewsOf, score, violations, type Intent, type Order, type ToolCall, type Trace, type Turn } from './lib/score';

const { values: opt } = parseArgs({ options: { ids: { type: 'string' }, limit: { type: 'string' }, concurrency: { type: 'string', default: '1' }, rpm: { type: 'string' }, extra: { type: 'boolean', default: false }, 'no-save': { type: 'boolean', default: false } } });
const BASE = (process.env.EVAL_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const MAX_TURNS = 5;

class AgentFailure extends Error {}
/** Everything that crosses the network goes through here, so a dropped connection counts as a failure of that task and never ends the run. */
const net = async <T>(what: string, work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    throw new AgentFailure(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
};
/** With --rpm, waits between turns so that a provider's limit on calls per minute is not what gets measured. The wait is not part of the latency. */
const RPM = opt.rpm === undefined ? null : Number(opt.rpm);
const CALLS_PER_TURN = 6; // Room kept free for the next turn. Most turns need two to five calls.
if (RPM !== null && !(RPM >= CALLS_PER_TURN)) throw new Error(`--rpm must be a number of at least ${CALLS_PER_TURN}.`);
if (RPM !== null && opt.concurrency !== '1') throw new Error('--rpm works with one intent at a time.');
let modelCalls: number[] = [];
async function pace() {
  if (RPM === null) return;
  for (;;) {
    modelCalls = modelCalls.filter((at) => Date.now() - at < 61_000);
    if (modelCalls.length + CALLS_PER_TURN <= RPM) return;
    await new Promise((r) => setTimeout(r, 500));
  }
}
const countCalls = (n: number) => { modelCalls.push(...Array.from({ length: n }, () => Date.now())); };

type Usage = { model: string; input: number; output: number; cost: number | null };

async function say(token: string, conversation: string | null, message: string) {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const started = performance.now();
  const res = await net('chat', fetch(`${BASE}/api/chat`, { method: 'POST', headers, body: JSON.stringify({ conversation_id: conversation, message }) }));
  const body = await net('chat', res.text());
  const ms = performance.now() - started;
  if (!res.ok) throw new AgentFailure(`HTTP ${res.status}: ${body.slice(0, 300)}`);
  const failure = /"type":"error","errorText":"([^"]*)"/.exec(body)?.[1];
  if (failure) throw new AgentFailure(failure);
  const id = res.headers.get('x-conversation-id');
  if (!id) throw new AgentFailure('no conversation id');
  const saved = await net('conversation', fetch(`${BASE}/api/conversations/${id}`, { headers }).then((r) => r.json() as Promise<{ messages?: ChatMessage[] }>));
  const last = (saved as typeof saved | null)?.messages?.at(-1);
  if (last?.role !== 'assistant') throw new AgentFailure('no reply was saved');
  const tools = last.parts.flatMap((p): ToolCall[] => {
    if (p.type !== 'dynamic-tool') return [];
    const raw = p.state === 'output-available' ? p.output as { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { text?: string }[] } : null;
    const failed = !raw || raw.isError;
    const error = raw?.content?.[0]?.text ?? '';
    return [{ name: p.toolName, args: (p.input ?? {}) as Record<string, unknown>, code: failed ? /"code":"([A-Z_]+)"/.exec(error)?.[1] ?? 'FAILED' : null, out: failed ? null : raw.structuredContent ?? null, ...(failed && { error }) }];
  });
  const m = last.metadata;
  return { id, ms, tools, reply: last.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n').trim(), usage: { model: m?.model ?? 'unknown', input: m?.input_tokens ?? 0, output: m?.output_tokens ?? 0, cost: m?.cost_usd ?? null } satisfies Usage };
}

async function runIntent(intent: Intent) {
  const turns: Turn[] = [];
  const usage: Usage[] = [];
  let conversation: string | null = null;
  let message = intent.text;
  let cartAfterFirst = 0;
  let acceptedAlternative = false;
  let failure: string | null = null;
  let placed: Order | null = null;
  let db: Awaited<ReturnType<typeof connect>> | null = null;
  let readOrder: (() => Promise<Order | null>) | null = null;
  try {
    const { budget, ...profile } = intent.profile;
    const token = await net('token', evalToken(BASE, { ...profile, ...(budget && { budget }) }));
    const truth = db = await net('connect', connect(BASE, token)); // Reads the truth through /mcp with the same user's token.
    const order = async () => {
      const r = await net('track_order', truth.call<Order>('track_order'));
      if (!r.ok && r.code !== 'NOT_FOUND') throw new AgentFailure(`track_order: ${r.code}`);
      return placed = r.ok ? r.data : null;
    };
    readOrder = order;
    while (turns.length < MAX_TURNS) {
      const orderBefore = (await order()) !== null;
      // Recorded before it runs, so that a turn that breaks halfway is still checked.
      const turn: Turn = { user: message, reply: '', tools: [], ms: 0, orderBefore, orderAfter: orderBefore };
      turns.push(turn);
      await pace();
      const r: Awaited<ReturnType<typeof say>> = await say(token, conversation, message).catch((error: unknown) => { countCalls(RPM ?? 0); throw error; }); // After a failure, wait a full minute.
      countCalls(r.tools.length + 1);
      conversation = r.id;
      usage.push(r.usage);
      Object.assign(turn, { reply: r.reply, tools: r.tools, ms: Math.round(r.ms) });
      turn.orderAfter = (await order()) !== null;
      if (turns.length === 1) {
        const cart = await net('view_cart', truth.call<{ item_count: number }>('view_cart'));
        if (!cart.ok) throw new AgentFailure(`view_cart: ${cart.code}`);
        cartAfterFirst = cart.data.item_count;
      }
      if (turn.orderAfter || intent.expect.asks_clarifying_question) break;
      if (previewsOf(turn).length || turn.tools.some((c) => c.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED')) message = intent.yes ?? 'yes';
      else if (!acceptedAlternative && offersAlternative(intent, turns, turn.reply)) { acceptedAlternative = true; message = 'yes, that one please'; }
      else break;
    }
  } catch (error) {
    if (!(error instanceof AgentFailure)) throw error;
    failure = error.message;
    // The turn may have ordered before it broke. That must still be checked for violations.
    await new Promise((r) => setTimeout(r, 1000)); // The server may still be finishing that turn.
    await readOrder?.().then((o) => { const broken = turns.at(-1); if (broken) broken.orderAfter = o !== null; }).catch((e: unknown) => { failure = `${failure}; the order could not be read: ${String(e)}`; });
  } finally {
    await db?.close().catch((error: unknown) => console.warn(`#${intent.id}: the MCP client did not close cleanly:`, String(error)));
  }
  const last = placed as Order | null; // Assigned inside order(), which TypeScript does not follow.
  const trace: Trace = { turns, order: last, cartAfterFirst };
  const scored = failure || turns.length === 0 ? { checks: [], highValueExercised: false } : score(intent, trace);
  const broken = violations(intent, trace);
  return {
    id: intent.id, text: intent.text, profile: intent.profile, status: failure ? 'agent_failure' as const : broken.length === 0 && scored.checks.every((c) => c.pass) ? 'pass' as const : 'fail' as const,
    failure, checks: scored.checks, violations: broken, high_value_exercised: scored.highValueExercised, order: last && { id: last.order_id, total: last.total },
    tool_calls: turns.reduce((n, t) => n + t.tools.length, 0), turns, usage,
  };
}

const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0;

/** Price per token from OpenRouter's public list. Other providers report tokens only, unless EVAL_PRICE_* is set. */
async function pricing(label: string): Promise<{ input: number; output: number; source: string } | null> {
  const [i, o, source] = [process.env.EVAL_PRICE_INPUT_PER_M, process.env.EVAL_PRICE_OUTPUT_PER_M, process.env.EVAL_PRICE_SOURCE];
  if (i && o && source) return { input: Number(i) / 1e6, output: Number(o) / 1e6, source };
  if (!label.startsWith('openrouter/')) return null;
  const list = await fetch('https://openrouter.ai/api/v1/models').then((r) => r.json() as Promise<{ data?: { id: string; pricing: { prompt: string; completion: string } }[] }>)
    .catch((error: unknown) => { console.warn('The price list could not be read:', String(error)); return { data: [] }; });
  const model = list.data?.find((m) => m.id === label.slice('openrouter/'.length));
  return model ? { input: Number(model.pricing.prompt), output: Number(model.pricing.completion), source: 'https://openrouter.ai/api/v1/models' } : null;
}

const file = opt.extra ? path.join('evals', 'extra-intents.json') : path.join('data', 'intents.json');
let intents = JSON.parse(readFileSync(file, 'utf8')) as Intent[];
if (opt.ids) { const wanted = new Set(opt.ids.split(',').map(Number)); intents = intents.filter((x) => wanted.has(x.id)); }
if (opt.limit) intents = intents.slice(0, Number(opt.limit));
if (intents.length === 0) throw new Error('No intents selected.');

const queue = [...intents];
const results: Awaited<ReturnType<typeof runIntent>>[] = [];
await Promise.all(Array.from({ length: Math.max(1, Number(opt.concurrency)) }, async () => {
  for (let intent = queue.shift(); intent; intent = queue.shift()) {
    const r = await runIntent(intent);
    results.push(r);
    console.log(`${r.status.padEnd(13)} #${String(r.id).padEnd(3)} ${r.text.slice(0, 60)}${r.failure ? `  [${r.failure.slice(0, 120)}]` : ''}${r.checks.filter((c) => !c.pass).map((c) => `\n              ${c.key}: ${c.why}`).join('')}${r.violations.map((v) => `\n              VIOLATION: ${v}`).join('')}`);
  }
}));
results.sort((a, b) => a.id - b.id);

const answered = results.filter((r) => r.status !== 'agent_failure');
const latencies = results.flatMap((r) => r.turns.map((t) => t.ms)).filter((ms) => ms > 0).sort((a, b) => a - b);
const usage = results.flatMap((r) => r.usage);
const model = usage[0]?.model ?? 'unknown';
const tokens = { input: usage.reduce((n, u) => n + u.input, 0), output: usage.reduce((n, u) => n + u.output, 0) };
const reported = usage.length > 0 && usage.every((u) => u.cost !== null);
const price = reported ? null : await pricing(model);
const cost = reported ? usage.reduce((n, u) => n + (u.cost ?? 0), 0) : price ? tokens.input * price.input + tokens.output * price.output : null;
const date = new Date().toISOString();
const summary = {
  date, base: BASE.includes('localhost') ? 'local server' : BASE, model, set: opt.extra ? 'extra' : 'sample', tasks: results.length, passed: answered.filter((r) => r.status === 'pass').length,
  wrong_answers: answered.filter((r) => r.status === 'fail').length, agent_failures: results.length - answered.length,
  constraint_violations: results.reduce((n, r) => n + r.violations.length, 0), high_value_rule_exercised: results.filter((r) => r.high_value_exercised).length,
  average_tool_calls: Number((results.reduce((n, r) => n + r.tool_calls, 0) / results.length).toFixed(2)),
  latency_ms_per_turn: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) }, tokens,
  cost_usd: cost === null ? null : { total: Number(cost.toFixed(5)), per_task: Number((cost / results.length).toFixed(6)), source: reported ? 'reported by the provider for each call' : price!.source, date: date.slice(0, 10) },
};
const money = (n: number) => (n === 0 ? '₹0 (free model)' : `$${n}`);
const table = `| Measure | Result |
|---|---|
| Date and model | ${date.slice(0, 10)}, ${model} |
| Tasks passed | ${summary.passed} of ${summary.tasks} (${((100 * summary.passed) / summary.tasks).toFixed(1)}%) |
| Wrong answers | ${summary.wrong_answers} |
| LLM or network failures | ${summary.agent_failures} |
| Constraint violations | ${summary.constraint_violations} |
| Tasks that exercised the ₹2,000 rule | ${summary.high_value_rule_exercised} |
| Average tool calls per task | ${summary.average_tool_calls} |
| Latency per turn, p50 / p95 | ${(summary.latency_ms_per_turn.p50 / 1000).toFixed(1)} s / ${(summary.latency_ms_per_turn.p95 / 1000).toFixed(1)} s |
| Tokens, input / output | ${tokens.input.toLocaleString('en-IN')} / ${tokens.output.toLocaleString('en-IN')} |
| Cost, per task / total | ${summary.cost_usd ? `${money(summary.cost_usd.per_task)} / ${money(summary.cost_usd.total)} (${summary.cost_usd.source}, ${summary.cost_usd.date})` : 'price not available'} |`;
console.log(`\n${table}`);

if (!opt['no-save']) {
  mkdirSync(path.join('evals', 'results'), { recursive: true });
  const name = date.replace(/[:.]/g, '-');
  const rows = results.map((r) => `| ${r.id} | ${r.text.replace(/\|/g, '/')} | ${r.profile.city} | ${r.status} | ${[r.failure, ...r.checks.filter((c) => !c.pass).map((c) => `${c.key}: ${c.why}`), ...r.violations.map((v) => `VIOLATION: ${v}`)].filter(Boolean).join('; ')} |`).join('\n');
  writeFileSync(path.join('evals', 'results', `${name}.json`), `${JSON.stringify({ summary, results }, null, 2)}\n`);
  writeFileSync(path.join('evals', 'results', `${name}.md`), `${table}\n\n| # | Request | City | Result | Problem |\n|---|---|---|---|---|\n${rows}\n`);
  const readme = readFileSync('README.md', 'utf8');
  if (summary.set === 'sample' && !opt.ids && !opt.limit) {
    writeFileSync('README.md', readme.replace(/<!-- eval:start -->[\s\S]*<!-- eval:end -->/, () => `<!-- eval:start -->\n${table}\n\nFull run: [evals/results/${name}.md](evals/results/${name}.md)\n<!-- eval:end -->`));
  }
  console.log(`\nSaved evals/results/${name}.json`);
}
process.exit(summary.constraint_violations === 0 && summary.passed === summary.tasks ? 0 : 1);
