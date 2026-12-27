import { eq } from 'drizzle-orm';
import type { Db } from '@/lib/db/client';
import { users } from '@/lib/db/schema';
import { notFound, type DomainError } from './errors';
import type { StageOffsets } from './lifecycle';

/** Everything a domain function needs from outside. Tests inject the clock. `previewSeconds` can only shorten the 10 minutes. */
export type Ctx = { db: Db; now: () => Date; offsets: StageOffsets; previewSeconds?: number };

/**
 * Runs one change for one user. The user row is locked first, so all changes by the same user happen one after
 * another and no two functions can take cart and preview locks in opposite orders.
 */
export function asUser<T>(ctx: Ctx, userId: string, fn: (tx: Ctx) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (db) => {
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
    if (!user) throw notFound('The account');
    return fn({ ...ctx, db });
  });
}

/** For outcomes that must be saved AND reported as an error. Throwing inside the transaction would undo the save. */
export type Outcome<T> = { ok: T } | { failed: DomainError };

export async function commitThenThrow<T>(outcome: Promise<Outcome<T>>): Promise<T> {
  const result = await outcome;
  if ('failed' in result) throw result.failed;
  return result.ok;
}
