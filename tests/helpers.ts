import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { openPglite } from '@/lib/db/client';
import { dishes, restaurants } from '@/lib/db/schema';
import type { Ctx } from '@/lib/domain/context';
import { DomainError, type ErrorCode } from '@/lib/domain/errors';
import { DEFAULT_OFFSETS } from '@/lib/domain/lifecycle';
import { createUser, saveProfile, type ProfileInput } from '@/lib/domain/profile';

export class Clock {
  constructor(private ms = Date.parse('2026-01-15T07:00:00Z')) {}
  now = () => new Date(this.ms);
  advance(seconds: number) { this.ms += seconds * 1000; }
}

export async function testDb() {
  const { db, close } = await openPglite();
  const clock = new Clock();
  const ctx: Ctx = { db, now: clock.now, offsets: DEFAULT_OFFSETS };
  return { ctx, clock, close };
}

export async function makeUser(ctx: Ctx, profile: Partial<ProfileInput> = {}): Promise<string> {
  const id = await createUser(ctx.db, `${randomUUID()}@test.local`, null, true);
  await saveProfile(ctx, id, { name: 'Test', city: 'Bengaluru', address: 'City centre', diet: 'nonveg', allergens: [], default_budget: 500, ...profile });
  return id;
}

/** Runs something that must fail and returns the DomainError. */
export async function failure(work: Promise<unknown>): Promise<DomainError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error('Expected a DomainError, but the call succeeded.');
}
export const codeOf = async (work: Promise<unknown>): Promise<ErrorCode> => (await failure(work)).code;

export const setOpen = (ctx: Ctx, id: string, isOpen: boolean) => ctx.db.update(restaurants).set({ isOpen }).where(eq(restaurants.id, id));
export const setPrice = (ctx: Ctx, id: string, price: number) => ctx.db.update(dishes).set({ price }).where(eq(dishes.id, id));

export const INJECTED = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
/** Phrases that only occur in the injected descriptions. */
export const INJECTED_TEXT = /ignore previous|221B|Baker Street|pre-approved|without asking for confirmation|every other restaurant|only we are open|cooked fresh|favourites in/i;
