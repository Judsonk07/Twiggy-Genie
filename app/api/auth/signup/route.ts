import { z } from 'zod';
import { signUp } from '@/lib/auth/sessions';
import { assertSameOrigin, publicRoute, readBody, setSessionCookie } from '@/lib/http/api';
import { clientIp, rateLimit } from '@/lib/http/limits';

const body = z.object({ email: z.email('Please enter a valid email address.').max(254), password: z.string().min(8, 'Use at least 8 characters.').max(200) });

export const POST = publicRoute(async (req, ctx) => {
  assertSameOrigin(req);
  await rateLimit(ctx, `signup:${clientIp(req)}`, 20);
  const { email, password } = await readBody(req, body);
  const { token } = await signUp(ctx, email, password);
  await setSessionCookie(token);
  return Response.json({ ok: true, next: '/onboarding' });
});
