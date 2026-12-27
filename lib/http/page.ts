import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { findProfile, type Profile } from '@/lib/domain/profile';
import type { Ctx } from '@/lib/domain/context';
import { currentUser } from './api';
import { getCtx } from './context';

export async function pageUser(): Promise<{ ctx: Ctx; userId: string | null; profile: Profile | null }> {
  await connection(); // Per-user pages are never prerendered at build time.
  const ctx = await getCtx();
  const userId = await currentUser(ctx);
  return { ctx, userId, profile: userId ? await findProfile(ctx.db, userId) : null };
}

/** For pages that need a logged-in user with a finished profile. */
export async function requireProfile(): Promise<{ ctx: Ctx; userId: string; profile: Profile }> {
  const { ctx, userId, profile } = await pageUser();
  if (!userId) redirect('/login');
  if (!profile) redirect('/onboarding');
  return { ctx, userId, profile };
}
