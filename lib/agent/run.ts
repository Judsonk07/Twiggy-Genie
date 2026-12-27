import { randomUUID } from 'node:crypto';
import { createMCPClient } from '@ai-sdk/mcp';
import {
  APICallError, convertToModelMessages, createUIMessageStreamResponse, isStepCount, pruneMessages, RetryError, streamText, toUIMessageStream,
  type LanguageModel, type ToolSet,
} from 'ai';
import { internalToken } from '@/lib/auth/tokens';
import { viewCart } from '@/lib/domain/cart';
import type { Ctx } from '@/lib/domain/context';
import { DomainError, toErrorBody } from '@/lib/domain/errors';
import { ALLERGENS, DIETS, normaliseAllergens, stricterDiet, tighten } from '@/lib/domain/guardrails';
import { readConstraints } from '@/lib/domain/language';
import { listOrders, previewIsCurrent, usualDish } from '@/lib/domain/order';
import { getProfile } from '@/lib/domain/profile';
import { isAffirmative, openGate } from './gate';
import { buildPrompt } from './prompt';
import { beginTurn, deleteMessage, loadMessages, saveMessage, updateConversation, type ChatMessage, type ChatMetadata, type Conversation } from './store';

const MAX_STEPS = 10;
const HISTORY_TURNS = 12;

type ToolResult = { isError?: boolean; content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown> };

const refuse = (error: DomainError): ToolResult => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(toErrorBody(error)) }] });
const errorCode = (result: ToolResult): string | null => {
  if (!result.isError) return null;
  const text = result.content[0]?.text ?? '';
  return /"code":"([A-Z_]+)"/.exec(text)?.[1] ?? 'UNKNOWN';
};

/** Only a statement about the speaker sets a diet for the chat. "Veg biryani" describes a dish. */
const ABOUT_SELF = /\b(?:i\s*(?:am|['’]m)|im|we\s*(?:are|['’]re)|main|mai|hum)\s+(?:a\s+|an\s+|pure\s+|strictly\s+|only\s+)*(?:veg(?:etarian)?|jain|eggetarian)\b/i;

/** What the user said in this message, merged into what holds for the chat. Diet and allergens only ever tighten (R8). */
export function mergeStated(c: Pick<Conversation, 'extraAllergens' | 'stricterDiet' | 'maxTotal'>, text: string, lastTurnExceededLimit: boolean) {
  const said = readConstraints(text);
  const diet = ABOUT_SELF.test(text) ? said.diet : null;
  const merged = tighten({ diet: c.stricterDiet ?? 'nonveg', allergens: c.extraAllergens }, { diet, allergens: said.allergens });
  // "Under 300 each" is about one dish. A plain yes right after "this is over your limit" lifts the limit.
  const limit = said.maxPrice !== null && !/\b(?:each|per)\b/i.test(text) ? said.maxPrice : lastTurnExceededLimit && isAffirmative(text) ? null : c.maxTotal;
  return { extraAllergens: merged.allergens, stricterDiet: merged.diet === 'nonveg' ? null : merged.diet, maxTotal: limit };
}

/** A message for the person in the chat. The details go to the server log. */
export function describeFailure(error: unknown): string {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) {
    if (cause.statusCode === 429) return 'Genie is getting too many requests right now. Please try again in a minute.';
    if (cause.statusCode === 401 || cause.statusCode === 402 || cause.statusCode === 403) return 'Genie\'s language model refused the connection. Your cart and orders still work.';
  }
  return 'Genie could not finish that answer. Your cart is safe. Please try again.';
}

/** Provider errors carry the whole request, with the user's address and messages. None of that belongs in a log. */
function logLine(error: unknown): string {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  return cause instanceof Error ? `${cause.name}${APICallError.isInstance(cause) ? ` ${cause.statusCode}` : ''}: ${cause.message.slice(0, 300)}` : 'unknown error';
}

export type TurnInput = {
  ctx: Ctx; userId: string; conversationId?: string; text: string; mcpUrl: string; model: LanguageModel; modelLabel: string; signal: AbortSignal;
};

export async function runTurn({ ctx, userId, conversationId, text, mcpUrl, model, modelLabel, signal }: TurnInput): Promise<Response> {
  await getProfile(ctx.db, userId); // Fails early for a user who has not finished onboarding.
  const c = await beginTurn(ctx, userId, conversationId, text);
  const userMessage: ChatMessage = { id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] };
  let mcp: Awaited<ReturnType<typeof createMCPClient>> | undefined;
  // Written once, however the turn ends.
  let closed = false;
  const finish = async (set: Partial<Conversation>) => {
    if (closed) return;
    closed = true;
    await updateConversation(ctx, c, { ...set, busyUntil: null });
    await mcp?.close();
  };

  try {
    const history = await loadMessages(ctx, userId, c.id, HISTORY_TURNS);
    await saveMessage(ctx, c, userMessage);
    const last = history.at(-1);
    const exceeded = last?.role === 'assistant' && JSON.stringify(last.parts).includes('EXCEEDS_MAX_TOTAL');
    Object.assign(c, mergeStated(c, text, exceeded));

    const isCurrent = c.pendingPreviewId !== null && await previewIsCurrent(ctx, userId, c.pendingPreviewId);
    const gate = openGate(c, text, isCurrent);
    const pending = c.pendingPreviewId === null ? 'none' as const : isCurrent ? 'waiting' as const : 'outdated' as const;
    if (!isCurrent) Object.assign(c, { pendingPreviewId: null, previewShownTurn: null, highValueAskedTurn: null });

    const [profile, cart, orders, usual] = [await getProfile(ctx.db, userId), await viewCart(ctx, userId), await listOrders(ctx, userId, 5), await usualDish(ctx, userId)];
    const system = buildPrompt({
      profile, cart, orders, usual, gate, pending, now: ctx.now(), highValueAsked: c.highValueAskedTurn !== null,
      chat: { allergens: c.extraAllergens, diet: c.stricterDiet, maxTotal: c.maxTotal },
    });

    mcp = await createMCPClient({ transport: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${await internalToken(userId)}` }, redirect: 'error' } });
    const tools = gateTools(await mcp.tools() as ToolSet, ctx, c, gate);

    const result = streamText({
      model, instructions: system, tools,
      activeTools: Object.keys(tools).filter((name) => name !== 'place_order' || gate.confirmationId !== null),
      messages: pruneMessages({
        messages: await convertToModelMessages([...history, userMessage], { tools, ignoreIncompleteToolCalls: true }),
        reasoning: 'before-last-message', toolCalls: 'before-last-12-messages', emptyMessages: 'remove',
      }),
      temperature: 0.2, maxRetries: 3, toolCallConcurrency: 1, stopWhen: isStepCount(MAX_STEPS), abortSignal: signal,
      // The last step may only talk, so a turn never ends in silence.
      prepareStep: ({ stepNumber }) => (stepNumber === MAX_STEPS - 1 ? { activeTools: [] } : undefined),
      onError: ({ error }) => { console.error('Genie turn failed:', logLine(error)); },
    });

    let cost: number | undefined;
    const stream = toUIMessageStream<ToolSet, ChatMessage>({
      stream: result.stream, tools, originalMessages: [...history, userMessage], generateMessageId: randomUUID, sendReasoning: false,
      onError: describeFailure,
      messageMetadata: ({ part }): ChatMetadata | undefined => {
        if (part.type === 'start') return { conversation_id: c.id, model: modelLabel };
        if (part.type === 'finish-step') {
          const reported = (part.providerMetadata?.openrouter as { usage?: { cost?: number } } | undefined)?.usage?.cost;
          if (typeof reported === 'number') cost = (cost ?? 0) + reported;
        }
        if (part.type === 'finish') return { input_tokens: part.totalUsage.inputTokens, output_tokens: part.totalUsage.outputTokens, ...(cost !== undefined && { cost_usd: cost }) };
        return undefined;
      },
      onEnd: async ({ responseMessage }) => {
        const answered = responseMessage.parts.some((p) => p.type === 'text' || p.type === 'dynamic-tool' || p.type.startsWith('tool-'));
        const spoke = responseMessage.parts.some((p) => p.type === 'text' && p.text.trim() !== '');
        if (answered) await saveMessage(ctx, c, responseMessage);
        else await deleteMessage(ctx, userId, userMessage.id); // Nothing happened, so a retry starts clean.
        // A preview counts as shown only if Genie also said something in the same turn.
        const shown = spoke ? {} : { pendingPreviewId: null, previewShownTurn: null, highValueAskedTurn: null };
        await finish({
          extraAllergens: c.extraAllergens, stricterDiet: c.stricterDiet, maxTotal: c.maxTotal,
          pendingPreviewId: c.pendingPreviewId, previewShownTurn: c.previewShownTurn, highValueAskedTurn: c.highValueAskedTurn, ...shown,
        });
      },
    });
    return createUIMessageStreamResponse({ stream, headers: { 'X-Conversation-Id': c.id, 'Cache-Control': 'no-cache, no-transform' } });
  } catch (error) {
    await deleteMessage(ctx, userId, userMessage.id);
    await finish({});
    throw error;
  }
}

/** Wraps the tools from the MCP server with the turn gate and with the constraints stated in this chat. */
export function gateTools(tools: ToolSet, ctx: Ctx, c: Conversation, gate: { confirmationId: string | null; confirmHighValue: boolean }): ToolSet {
  const forgetPreview = () => {
    if (c.pendingPreviewId === null) return Promise.resolve();
    Object.assign(c, { pendingPreviewId: null, previewShownTurn: null, highValueAskedTurn: null });
    return updateConversation(ctx, c, { pendingPreviewId: null, previewShownTurn: null, highValueAskedTurn: null }).then(() => undefined);
  };

  const before: Record<string, (args: Record<string, unknown>) => Record<string, unknown> | DomainError> = {
    search_restaurants: (args) => withStated(args, c),
    add_to_cart: (args) => withStated(args, c),
    preview_order: (args) => (typeof args.max_total === 'number' || c.maxTotal === null ? args : { ...args, max_total: c.maxTotal }),
    place_order: (args) => {
      if (gate.confirmationId === null || args.confirmation_id !== gate.confirmationId) {
        return new DomainError('CONFIRMATION_INVALID', 'Blocked: the user has not said a clear yes to this preview in a separate message. Nothing was ordered.', {
          nextStep: 'Show the current preview and wait for the user\'s next message.' });
      }
      return { ...args, confirm_high_value: gate.confirmHighValue };
    },
  };
  const after: Record<string, (result: ToolResult) => Promise<void> | void> = {
    add_to_cart: () => forgetPreview(), // Also on refusal: new constraints may have changed the cart.
    preview_order: (result) => {
      const id = result.structuredContent?.confirmation_id;
      Object.assign(c, typeof id === 'string' ? { pendingPreviewId: id, previewShownTurn: c.turn, highValueAskedTurn: null } : { pendingPreviewId: null, previewShownTurn: null, highValueAskedTurn: null });
    },
    place_order: (result) => {
      if (errorCode(result) === 'HIGH_VALUE_CONFIRMATION_REQUIRED') c.highValueAskedTurn = c.turn;
      else Object.assign(c, { pendingPreviewId: null, previewShownTurn: null, highValueAskedTurn: null, ...(!result.isError && { maxTotal: null }) });
    },
  };

  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
    const execute = tool.execute;
    if (!execute) throw new Error(`The MCP tool ${name} cannot be executed.`);
    return [name, {
      ...tool,
      execute: async (input: unknown, options: Parameters<typeof execute>[1]) => {
        const args = before[name]?.((input ?? {}) as Record<string, unknown>) ?? input;
        if (args instanceof DomainError) return refuse(args);
        const result = await execute(args, options) as ToolResult;
        await after[name]?.(result);
        return result;
      },
    }];
  })) as ToolSet;
}

function withStated(args: Record<string, unknown>, c: Pick<Conversation, 'extraAllergens' | 'stricterDiet'>): Record<string, unknown> {
  if (c.extraAllergens.length === 0 && c.stricterDiet === null) return args;
  const given = Array.isArray(args.exclude_allergens) ? args.exclude_allergens.map(String) : [];
  const known = new Set<string>(ALLERGENS);
  // Unknown words are passed on, so the server can tell the user that it cannot check them.
  const extra = given.filter((a) => !known.has(a));
  const allergens = [...new Set([...normaliseAllergens(given.filter((a) => known.has(a))), ...c.extraAllergens, ...extra])];
  const diet = typeof args.diet === 'string' ? DIETS.find((d) => d === args.diet) : undefined;
  return { ...args, ...(allergens.length && { exclude_allergens: allergens }), ...(c.stricterDiet && { diet: stricterDiet(c.stricterDiet, diet) }) };
}
