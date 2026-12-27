import { eq } from 'drizzle-orm';
import type { Db } from '@/lib/db/client';
import { profiles, users } from '@/lib/db/schema';
import { CITY_CENTRES, normaliseCity, resolveLocation } from './cities';
import type { Ctx } from './context';
import { DomainError, invalidInput, notFound } from './errors';
import type { Point } from './eta';
import { normaliseAllergens, normaliseDiet, type Constraints } from './guardrails';
import { cleanName } from './text';

export type Profile = typeof profiles.$inferSelect;

export type ProfileInput = {
  name: string; city: string; address: string; diet: string; allergens: string[]; default_budget: number; location?: Point | null;
};

export async function getProfile(db: Db, userId: string): Promise<Profile> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  if (!profile) throw notFound('Your profile', 'The user has to finish setting up their profile in the Twiggy app first.');
  return profile;
}

export const findProfile = async (db: Db, userId: string): Promise<Profile | null> =>
  (await db.select().from(profiles).where(eq(profiles.userId, userId)))[0] ?? null;

export const profileConstraints = (p: Profile): Constraints => ({ diet: p.diet, allergens: p.allergens });

export function parseProfile(input: ProfileInput): { values: Omit<Profile, 'userId'>; locationSource: 'device' | 'city_centre' } {
  const city = normaliseCity(input.city);
  const name = cleanName(input.name);
  const addressText = cleanAddress(input.address);
  if (!name) throw invalidInput('Please enter a name.');
  if (!addressText) throw invalidInput('Please enter a delivery address.');
  if (!Number.isInteger(input.default_budget) || input.default_budget < 1 || input.default_budget > 100_000) {
    throw invalidInput('Budget must be a whole number of rupees between 1 and 1,00,000.');
  }
  const { source, lat, lng } = resolveLocation(city, input.location);
  return {
    values: { name, city, addressText, lat, lng, diet: normaliseDiet(input.diet), allergens: normaliseAllergens(input.allergens), defaultBudget: input.default_budget },
    locationSource: source,
  };
}

const atCityCentre = (p: Profile) => p.lat === CITY_CENTRES[normaliseCity(p.city)].lat && p.lng === CITY_CENTRES[normaliseCity(p.city)].lng;
const cleanAddress = (address: string) => address.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
const sameAddress = (p: Profile, input: ProfileInput) => p.city === normaliseCity(input.city) && p.addressText === cleanAddress(input.address);

/** When no location is sent, a saved device location is kept as long as the address it was shared for stays the same. Null removes it. */
export async function saveProfile(ctx: Ctx, userId: string, input: ProfileInput) {
  const stored = input.location === undefined ? await findProfile(ctx.db, userId) : null;
  const { values, locationSource } = parseProfile(stored && sameAddress(stored, input) && !atCityCentre(stored) ? { ...input, location: { lat: stored.lat, lng: stored.lng } } : input);
  await ctx.db.insert(profiles).values({ userId, ...values }).onConflictDoUpdate({ target: profiles.userId, set: values });
  return { profile: profileView({ userId, ...values }), location_source: locationSource };
}

export const profileView = (p: Profile) => ({
  name: p.name, city: p.city, address: p.addressText, diet: p.diet, allergens: p.allergens, default_budget: p.defaultBudget,
  uses_city_centre: atCityCentre(p),
});
export type ProfileView = ReturnType<typeof profileView>;

export async function createUser(db: Db, email: string, passwordHash: string | null, isEval = false): Promise<string> {
  const [row] = await db.insert(users).values({ email: email.toLowerCase(), passwordHash, isEval }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
  if (!row) throw new DomainError('EMAIL_TAKEN', 'An account with this email already exists. Try logging in.');
  return row.id;
}
