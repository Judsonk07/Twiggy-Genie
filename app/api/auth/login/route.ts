import { z } from 'zod';
import { logIn } from '@/lib/auth/sessions';
import { findProfile } from '@/lib/domain/profile';
import { assertSameOrigin, publicRoute, readBody, setSessionCookie } from '@/lib/http/api';
import { clientIp, rateLimit } from '@/lib/http/limits';

const body = z.object({ email: z.string().trim().min(1).max(254), password: z.string().min(1).max(200) });

export const POST = publicRoute(async (req, ctx) => {
  assertSameOrigin(req);
  const { email, password } = await readBody(req, body);
  await rateLimit(ctx, `login:${clientIp(req)}`, 30);
  await rateLimit(ctx, `login:${email.toLowerCase()}`, 10);
  const { token, userId } = await logIn(ctx, email, password);
  await setSessionCookie(token);
  return Response.json({ ok: true, next: (await findProfile(ctx.db, userId)) ? '/chat' : '/onboarding' });
});
