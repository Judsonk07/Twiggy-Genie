import { listConversations } from '@/lib/agent/store';
import { userRoute } from '@/lib/http/api';

export const GET = userRoute(async ({ ctx, userId }) => ({ conversations: await listConversations(ctx, userId) }));
