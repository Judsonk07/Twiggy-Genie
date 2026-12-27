import { listConversations } from '@/lib/agent/store';
import { publicRoute } from '@/lib/http/api';
import { chatUser } from '@/lib/http/chat-user';

export const GET = publicRoute(async (req, ctx) => Response.json({ conversations: await listConversations(ctx, await chatUser(ctx, req)) }));
