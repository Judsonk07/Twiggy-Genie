import { closeGroupLink, createGroupLink } from '@/lib/domain/group';
import { userRoute } from '@/lib/http/api';
import { appUrl } from '@/lib/env';

export const POST = userRoute(async ({ ctx, userId }) => {
  const { token, expires_at } = await createGroupLink(ctx, userId);
  return { url: `${appUrl()}/group/${token}`, expires_at };
});
export const DELETE = userRoute(async ({ ctx, userId }) => { await closeGroupLink(ctx, userId); return { ok: true }; });
