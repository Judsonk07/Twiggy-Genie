import { listConversations } from '@/lib/agent/store';
import { publicRoute } from '@/lib/http/api';
import { requestUser } from '@/lib/http/api';

export const GET = publicRoute(async (req, ctx) => Response.json({ conversations: await listConversations(ctx, await requestUser(ctx, req)) }));
