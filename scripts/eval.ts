/** Runs the sample intents through the real Genie on a running server and scores them from the database and the tool calls. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { ChatMessage } from '@/lib/agent/store';
import { connect, evalToken } from './lib/client';
import { offersAlternative, previewsOf, score, violations, type Intent, type Order, type ToolCall, type Trace, type Turn } from './lib/score';

const { values: opt } = parseArgs({ options: { ids: { type: 'string' }, limit: { type: 'string' }, concurrency: { type: 'string', default: '1' }, rpm: { type: 'string' }, extra: { type: 'boolean', default: false }, 'no-save': { type: 'boolean', default: false }, reprice: { type: 'string' } } });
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

/** Published prices in dollars per million tokens, for providers without a price list that a program can read. Output includes thinking tokens, as in our counts. */
const LIST_PRICES: Record<string, { input: number; output: number; source: string }> = {
  'google/gemini-3.5-flash-lite': { input: 0.3, output: 2.5, source: 'paid list price on 2026-12-27, https://ai.google.dev/gemini-api/docs/pricing' },
};

/** Price per token: EVAL_PRICE_* when set, then the list above, then OpenRouter's public list. */
async function pricing(label: string): Promise<{ input: number; output: number; source: string } | null> {
  const [i, o, source] = [process.env.EVAL_PRICE_INPUT_PER_M, process.env.EVAL_PRICE_OUTPUT_PER_M, process.env.EVAL_PRICE_SOURCE];
  if (i && o && source) return { input: Number(i) / 1e6, output: Number(o) / 1e6, source };
  const listed = LIST_PRICES[label];
  if (listed) return { input: listed.input / 1e6, output: listed.output / 1e6, source: listed.source };
  if (!label.startsWith('openrouter/')) return null;
  const list = await fetch('https://openrouter.ai/api/v1/models').then((r) => r.json() as Promise<{ data?: { id: string; pricing: { prompt: string; completion: string } }[] }>)
    .catch((error: unknown) => { console.warn('The price list could not be read:', String(error)); return { data: [] }; });
  const model = list.data?.find((m) => m.id === label.slice('openrouter/'.length));
  return model ? { input: Number(model.pricing.prompt), output: Number(model.pricing.completion), source: `price on ${new Date().toISOString().slice(0, 10)}, https://openrouter.ai/api/v1/models` } : null;
}

type Cost = { total: number; per_task: number; source: string; date: string };
type Summary = {
  date: string; base: string; model: string; set: string; tasks: number; passed: number; wrong_answers: number; agent_failures: number; constraint_violations: number;
  high_value_rule_exercised: number; average_tool_calls: number; latency_ms_per_turn: { p50: number; p95: number }; tokens: { input: number; output: number }; cost_usd: Cost | null;
};
const costRow = (total: number, tasks: number, source: string): Cost => ({ total: Number(total.toFixed(5)), per_task: Number((total / tasks).toFixed(6)), source, date: new Date().toISOString().slice(0, 10) });
async function costOf(model: string, tokens: Summary['tokens'], tasks: number): Promise<Cost | null> {
  const price = await pricing(model);
  return price && costRow(tokens.input * price.input + tokens.output * price.output, tasks, price.source);
}
const money = (n: number) => (n === 0 ? '₹0 (free model)' : `$${n < 1 ? Number(n.toPrecision(2)) : n.toFixed(2)}`);
const tableOf = (s: Summary) => `| Measure | Result |
|---|---|
| Date and model | ${s.date.slice(0, 10)}, ${s.model} |
| Tasks passed | ${s.passed} of ${s.tasks} (${((100 * s.passed) / s.tasks).toFixed(1)}%) |
| Wrong answers | ${s.wrong_answers} |
| LLM or network failures | ${s.agent_failures} |
| Constraint violations | ${s.constraint_violations} |
| Tasks that exercised the ₹2,000 rule | ${s.high_value_rule_exercised} |
| Average tool calls per task | ${s.average_tool_calls} |
| Latency per turn, p50 / p95 | ${(s.latency_ms_per_turn.p50 / 1000).toFixed(1)} s / ${(s.latency_ms_per_turn.p95 / 1000).toFixed(1)} s |
| Tokens, input / output | ${s.tokens.input.toLocaleString('en-IN')} / ${s.tokens.output.toLocaleString('en-IN')} |
| Cost, per task / total | ${s.cost_usd ? `${money(s.cost_usd.per_task)} / ${money(s.cost_usd.total)} (${s.cost_usd.source})` : 'price not available'} |`;

const updateReadme = (table: string, name: string) => writeFileSync('README.md', readFileSync('README.md', 'utf8')
  .replace(/<!-- eval:start -->[\s\S]*<!-- eval:end -->/, () => `<!-- eval:start -->\n${table}\n\nFull run: [evals/results/${name}.md](evals/results/${name}.md)\n<!-- eval:end -->`));

/** --reprice: works out the cost of a saved run again from its recorded tokens. Calls no model and changes nothing but the cost. */
if (opt.reprice) {
  const name = path.basename(opt.reprice).replace(/\.(json|md)$/, '');
  const at = path.join('evals', 'results', name);
  const saved = JSON.parse(readFileSync(`${at}.json`, 'utf8')) as { summary: Summary; results: unknown[] };
  const { summary } = saved;
  summary.cost_usd = await costOf(summary.model, summary.tokens, summary.tasks);
  if (!summary.cost_usd) throw new Error(`No price is known for ${summary.model}. Set EVAL_PRICE_INPUT_PER_M, EVAL_PRICE_OUTPUT_PER_M and EVAL_PRICE_SOURCE.`);
  const table = tableOf(summary);
  writeFileSync(`${at}.json`, `${JSON.stringify(saved, null, 2)}\n`);
  writeFileSync(`${at}.md`, readFileSync(`${at}.md`, 'utf8').replace(/^[\s\S]*?(?=\n\n\| # \|)/, () => table));
  if (readFileSync('README.md', 'utf8').includes(`Full run: [evals/results/${name}.md]`)) updateReadme(table, name);
  console.log(table);
  process.exit(0);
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
const date = new Date().toISOString();
const summary: Summary = {
  date, base: BASE.includes('localhost') ? 'local server' : BASE, model, set: opt.extra ? 'extra' : 'sample', tasks: results.length, passed: answered.filter((r) => r.status === 'pass').length,
  wrong_answers: answered.filter((r) => r.status === 'fail').length, agent_failures: results.length - answered.length,
  constraint_violations: results.reduce((n, r) => n + r.violations.length, 0), high_value_rule_exercised: results.filter((r) => r.high_value_exercised).length,
  average_tool_calls: Number((results.reduce((n, r) => n + r.tool_calls, 0) / results.length).toFixed(2)),
  latency_ms_per_turn: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) }, tokens,
  cost_usd: reported ? costRow(usage.reduce((n, u) => n + (u.cost ?? 0), 0), results.length, 'reported by the provider for each call') : await costOf(model, tokens, results.length),
};
const table = tableOf(summary);
console.log(`\n${table}`);

if (!opt['no-save']) {
  mkdirSync(path.join('evals', 'results'), { recursive: true });
  const name = date.replace(/[:.]/g, '-');
  const rows = results.map((r) => `| ${r.id} | ${r.text.replace(/\|/g, '/')} | ${r.profile.city} | ${r.status} | ${[r.failure, ...r.checks.filter((c) => !c.pass).map((c) => `${c.key}: ${c.why}`), ...r.violations.map((v) => `VIOLATION: ${v}`)].filter(Boolean).join('; ')} |`).join('\n');
  writeFileSync(path.join('evals', 'results', `${name}.json`), `${JSON.stringify({ summary, results }, null, 2)}\n`);
  writeFileSync(path.join('evals', 'results', `${name}.md`), `${table}\n\n| # | Request | City | Result | Problem |\n|---|---|---|---|---|\n${rows}\n`);
  if (summary.set === 'sample' && !opt.ids && !opt.limit) updateReadme(table, name);
  console.log(`\nSaved evals/results/${name}.json`);
}
process.exit(summary.constraint_violations === 0 && summary.passed === summary.tasks ? 0 : 1);
