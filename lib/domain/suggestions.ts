import type { Ctx } from './context';
import { constraintsInForce } from './constraints';
import { distanceTo, findListings, openInCity } from './catalog';
import { checkDish } from './guardrails';
import { usualDish } from './order';
import { getProfile } from './profile';

export type Meal = 'breakfast' | 'lunch' | 'snack' | 'dinner' | 'late night';

const MEAL_WORDS: Record<Meal, RegExp> = {
  breakfast: /idli|dosa|upma|vada|paratha|kathi/i,
  lunch: /thali|biryani|rice|dal|khichdi|bowl|chole/i,
  snack: /chaat|puri|dabeli|vada pav|pav bhaji|chikki|manchurian|kathi/i,
  dinner: /biryani|paneer|chicken|noodles|rogan|dal|curry|dosa/i,
  'late night': /brownie|custard|gulab|rasmalai|noodles|rice|roll|biryani/i,
};

export function mealAt(now: Date): Meal {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (hour >= 5 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 16 && hour < 19) return 'snack';
  return hour >= 19 && hour < 23 ? 'dinner' : 'late night';
}

/** First messages for an empty chat: safe, open, local dishes that suit the time of day in India. */
export async function firstMessages(ctx: Ctx, userId: string): Promise<{ meal: Meal; messages: string[] }> {
  const meal = mealAt(ctx.now());
  const [profile, usual] = [await getProfile(ctx.db, userId), await usualDish(ctx, userId)];
  const { constraints } = await constraintsInForce(ctx.db, profile);
  const available = (await findListings(ctx.db, openInCity(profile.city))).filter((l) => checkDish(l.dish, constraints).allowed);
  const usualIsAvailable = usual !== null && available.some((l) => l.dish.id === usual.dish_id);
  const pool = available
    .filter((l) => MEAL_WORDS[meal].test(l.dish.name) && l.dish.price <= profile.defaultBudget)
    .map((l) => ({ name: l.dish.name.replace(/ \((?:Regular|Combo|Large|Special)\)$/, ''), score: l.dish.rating - (l.dish.prepMinutes + distanceTo(l.restaurant, profile).travel) / 60 }))
    .sort((a, b) => b.score - a.score);
  const dishes = [...new Set(pool.map((p) => p.name))].slice(0, 3);
  return { meal, messages: [...(usualIsAvailable ? ['My usual, please'] : []), ...dishes.map((d) => `${d} for ${meal === 'late night' ? 'a late bite' : meal}`), `Something spicy under ₹${Math.min(300, profile.defaultBudget)}`] };
}
