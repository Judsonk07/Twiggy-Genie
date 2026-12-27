import { cookies } from 'next/headers';
import { endSession, SESSION_COOKIE } from '@/lib/auth/sessions';
import { assertSameOrigin, publicRoute, setSessionCookie } from '@/lib/http/api';

export const POST = publicRoute(async (req, ctx) => {
  assertSameOrigin(req);
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await endSession(ctx, token);
  await setSessionCookie(null);
  return Response.json({ ok: true });
});
