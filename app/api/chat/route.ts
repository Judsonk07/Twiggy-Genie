import { z } from 'zod';
import { chooseModel } from '@/lib/agent/providers';
import { runTurn } from '@/lib/agent/run';
import { chatUser } from '@/lib/http/chat-user';
import { publicRoute, readBody } from '@/lib/http/api';
import { rateLimit } from '@/lib/http/limits';
import { appUrl } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Only the new message is accepted. History comes from the database, never from the browser. */
const body = z.strictObject({ conversation_id: z.uuid().nullish(), message: z.string().trim().min(1, 'Type a message first.').max(1000, 'Please keep it under 1,000 characters.') });

export const POST = publicRoute(async (req, ctx) => {
  const userId = await chatUser(ctx, req);
  const { conversation_id, message } = await readBody(req, body);
  await rateLimit(ctx, `chat:${userId}`, 20);
  const { model, label } = chooseModel();
  return runTurn({ ctx, userId, conversationId: conversation_id ?? undefined, text: message, mcpUrl: `${appUrl()}/mcp`, model, modelLabel: label, signal: req.signal });
});
