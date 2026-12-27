import { and, eq } from 'drizzle-orm';
import type { Db } from '@/lib/db/client';
import { carts } from '@/lib/db/schema';
import { allergenLabel, dietLabel, tighten, type Allergen, type Constraints, type Diet } from './guardrails';
import { profileConstraints, type Profile } from './profile';

type CartRules = { stricterDiet: Diet | null; extraAllergens: Allergen[] };

/** What holds for this user now: the profile, tightened by what was said for the active cart. */
export const inForce = (profile: Profile, cart: CartRules | null | undefined): Constraints =>
  tighten(profileConstraints(profile), { diet: cart?.stricterDiet, allergens: cart?.extraAllergens });

export async function constraintsInForce(db: Db, profile: Profile): Promise<{ constraints: Constraints; note: string | null }> {
  const [cart] = await db.select({ stricterDiet: carts.stricterDiet, extraAllergens: carts.extraAllergens }).from(carts)
    .where(and(eq(carts.userId, profile.userId), eq(carts.status, 'active')));
  const constraints = inForce(profile, cart);
  const added = constraints.allergens.filter((a) => !profile.allergens.includes(a));
  const rules = [added.length ? `no ${added.map(allergenLabel).join(', ')}` : null, constraints.diet === profile.diet ? null : `${dietLabel[constraints.diet]} only`].filter(Boolean);
  return { constraints, note: rules.length ? `Rules stated earlier for the current cart also apply: ${rules.join('; ')}.` : null };
}
