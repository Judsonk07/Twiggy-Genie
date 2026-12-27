import { loadMessages } from '@/lib/agent/store';
import { errorResponse } from '@/lib/http/api';
import { requestUser } from '@/lib/http/api';
import { getCtx } from '@/lib/http/context';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const ctx = await getCtx();
    return Response.json({ messages: await loadMessages(ctx, await requestUser(ctx, req), (await params).id) });
  } catch (error) {
    return errorResponse(error);
  }
}
