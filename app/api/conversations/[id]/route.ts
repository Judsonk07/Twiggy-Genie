import { loadMessages } from '@/lib/agent/store';
import { userRoute } from '@/lib/http/api';

export const GET = userRoute(async ({ ctx, userId, params }) => ({ messages: await loadMessages(ctx, userId, params.id ?? '') }));
