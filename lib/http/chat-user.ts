import { bearerUser } from '@/lib/auth/tokens';
import type { Ctx } from '@/lib/domain/context';
import { DomainError } from '@/lib/domain/errors';
import { assertSameOrigin, currentUser } from './api';

/** The chat accepts a session cookie or, for evals, an MCP token. Every ownership check after this is the same. */
export async function chatUser(ctx: Ctx, req: Request): Promise<string> {
  if (req.headers.has('authorization')) {
    const auth = await bearerUser(ctx, req);
    if (auth) return auth.userId;
  } else {
    assertSameOrigin(req);
    const userId = await currentUser(ctx);
    if (userId) return userId;
  }
  throw new DomainError('UNAUTHORIZED', 'Please log in first.');
}
