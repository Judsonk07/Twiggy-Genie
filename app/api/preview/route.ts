import { previewOrder } from '@/lib/domain/order';
import { readBody, userRoute } from '@/lib/http/api';
import { previewInput } from '@/lib/schemas';

export const POST = userRoute(async ({ req, ctx, userId }) => previewOrder(ctx, userId, await readBody(req, previewInput)));
