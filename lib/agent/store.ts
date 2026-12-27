import { and, asc, desc, eq, exists, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { UIMessage } from 'ai';
import { conversations, messages } from '@/lib/db/schema';
import type { Ctx } from '@/lib/domain/context';
import { DomainError, notFound } from '@/lib/domain/errors';

export type ChatMetadata = { conversation_id?: string; model?: string; input_tokens?: number; output_tokens?: number; cost_usd?: number; error?: string };
export type ChatMessage = UIMessage<ChatMetadata>;
export type Conversation = typeof conversations.$inferSelect;

const TURN_SECONDS = 90;
const UUID = /^[0-9a-f-]{36}$/i;

const own = (userId: string, id: string) => {
  if (!UUID.test(id)) throw notFound('That conversation');
  return and(eq(conversations.id, id), eq(conversations.userId, userId));
};

/** Claims the conversation for one turn, so that two requests cannot run at the same time. */
export async function beginTurn(ctx: Ctx, userId: string, id: string | undefined, text: string): Promise<Conversation> {
  const now = ctx.now();
  const busyUntil = new Date(now.getTime() + TURN_SECONDS * 1000);
  if (!id) {
    const [created] = await ctx.db.insert(conversations).values({ userId, turn: 1, title: text.slice(0, 80), busyUntil, createdAt: now, updatedAt: now }).returning();
    return created!;
  }
  const [claimed] = await ctx.db.update(conversations).set({ turn: sql`${conversations.turn} + 1`, busyUntil, updatedAt: now })
    .where(and(own(userId, id), or(isNull(conversations.busyUntil), lt(conversations.busyUntil, now)))).returning();
  if (claimed) return claimed;
  const [exists] = await ctx.db.select({ id: conversations.id }).from(conversations).where(own(userId, id));
  if (!exists) throw notFound('That conversation');
  throw new DomainError('BUSY', 'Genie is still answering your last message. Wait a moment or stop it first.');
}

export const updateConversation = (ctx: Ctx, conversation: Conversation, set: Partial<Conversation>) =>
  ctx.db.update(conversations).set(set).where(and(eq(conversations.id, conversation.id), eq(conversations.userId, conversation.userId)));

export async function saveMessage(ctx: Ctx, c: Conversation, message: ChatMessage): Promise<void> {
  await ctx.db.insert(messages).values({
    id: message.id, conversationId: c.id, userId: c.userId, turn: c.turn, role: message.role === 'user' ? 'user' : 'assistant', parts: message.parts, metadata: message.metadata ?? null, createdAt: ctx.now(),
  });
}
export const deleteMessage = (ctx: Ctx, userId: string, id: string) => ctx.db.delete(messages).where(and(eq(messages.id, id), eq(messages.userId, userId)));

/** Whole turns only, so a tool call is never separated from its result. */
export async function loadMessages(ctx: Ctx, userId: string, conversationId: string, lastTurns?: number): Promise<ChatMessage[]> {
  const [c] = await ctx.db.select({ turn: conversations.turn }).from(conversations).where(own(userId, conversationId));
  if (!c) throw notFound('That conversation');
  const rows = await ctx.db.select().from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.userId, userId), lastTurns ? gt(messages.turn, c.turn - lastTurns) : undefined))
    .orderBy(asc(messages.turn), desc(messages.role)); // 'user' before 'assistant'
  return rows.map((m) => ({ id: m.id, role: m.role, parts: m.parts as ChatMessage['parts'], ...(m.metadata ? { metadata: m.metadata as ChatMetadata } : {}) }));
}

export async function listConversations(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt }).from(conversations)
    .where(and(eq(conversations.userId, userId), exists(ctx.db.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, conversations.id))))).orderBy(desc(conversations.updatedAt)).limit(30);
  return rows.map((r) => ({ id: r.id, title: r.title, updated_at: r.updatedAt.toISOString() }));
}
export type ConversationSummary = Awaited<ReturnType<typeof listConversations>>[number];
