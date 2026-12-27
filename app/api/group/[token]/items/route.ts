import { z } from 'zod';
import { addAsFriend } from '@/lib/domain/group';
import { assertSameOrigin, errorResponse, readBody } from '@/lib/http/api';
import { getCtx } from '@/lib/http/context';
import { clientIp, rateLimit } from '@/lib/http/limits';

const body = z.object({
  name: z.string().trim().min(1, 'Please enter your name.').max(60), dish_id: z.string().max(20), quantity: z.int().min(1).max(10).default(1),
  allergens: z.array(z.string().max(60)).max(30).default([]), diet: z.string().max(40).optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  try {
    assertSameOrigin(req);
    const ctx = await getCtx();
    await rateLimit(ctx, `group:${clientIp(req)}`, 60);
    return Response.json(await addAsFriend(ctx, (await params).token, await readBody(req, body)));
  } catch (error) {
    return errorResponse(error);
  }
}
