import { and, eq, inArray, type SQL } from 'drizzle-orm';
import type { Db } from '@/lib/db/client';
import { dishes, restaurants } from '@/lib/db/schema';
import { notFound } from './errors';
import { haversineKm, travelMinutes, type Point } from './eta';
import { checkDish, type Constraints } from './guardrails';
import { cleanName, words } from './text';

/** The only restaurant columns the domain reads. `description_raw` is deliberately absent (R5). */
const restaurantColumns = {
  id: restaurants.id, name: restaurants.name, city: restaurants.city, cuisine: restaurants.cuisine,
  lat: restaurants.lat, lng: restaurants.lng, rating: restaurants.rating, openHours: restaurants.openHours,
  isOpen: restaurants.isOpen, priceBand: restaurants.priceBand,
};
const dishColumns = {
  id: dishes.id, restaurantId: dishes.restaurantId, name: dishes.name, vegType: dishes.vegType, jainFriendly: dishes.jainFriendly,
  spiceLevel: dishes.spiceLevel, allergens: dishes.allergens, price: dishes.price, prepMinutes: dishes.prepMinutes, rating: dishes.rating,
};

export type Restaurant = Omit<typeof restaurants.$inferSelect, 'descriptionRaw'>;
export type Dish = typeof dishes.$inferSelect;
export type Listing = { dish: Dish; restaurant: Restaurant };

const oneDecimal = (n: number) => Math.round(n * 10) / 10; // `real` columns come back as 4.699999
const toRestaurant = (r: Restaurant): Restaurant => ({ ...r, name: cleanName(r.name), rating: oneDecimal(r.rating) });
const toDish = (d: Dish): Dish => ({ ...d, name: cleanName(d.name), rating: oneDecimal(d.rating) });

export async function findListings(db: Db, where: SQL | undefined): Promise<Listing[]> {
  const rows = await db.select({ dish: dishColumns, restaurant: restaurantColumns }).from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id)).where(where).orderBy(dishes.id);
  return rows.map((r) => ({ dish: toDish(r.dish), restaurant: toRestaurant(r.restaurant) }));
}

export const normaliseId = (id: string) => id.trim().toUpperCase();

export async function getListing(db: Db, dishId: string): Promise<Listing> {
  const [listing] = await findListings(db, eq(dishes.id, normaliseId(dishId)));
  if (!listing) throw notFound('That dish', 'Use a dish id returned by search_restaurants or get_menu, for example "D0001".');
  return listing;
}

export async function getRestaurant(db: Db, restaurantId: string): Promise<Restaurant> {
  const [r] = await db.select(restaurantColumns).from(restaurants).where(eq(restaurants.id, normaliseId(restaurantId)));
  if (!r) throw notFound('That restaurant', 'Use a restaurant id returned by search_restaurants, for example "R001".');
  return toRestaurant(r);
}

export async function dishesByIds(db: Db, ids: string[]): Promise<Map<string, Dish>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select(dishColumns).from(dishes).where(inArray(dishes.id, ids));
  return new Map(rows.map((d) => [d.id, toDish(d)]));
}

export function distanceTo(restaurant: Restaurant, from: Point) {
  const km = haversineKm(from, restaurant);
  return { distanceKm: Math.round(km * 1000) / 1000, travel: travelMinutes(km) };
}

export type Alternative = { dish_id: string; name: string; price: number; spice_level: number; restaurant_id: string; restaurant_name: string };

const baseWords = (name: string) => words(name.replace(/\((?:regular|combo|large|special)\)/gi, ' '));

/** What an alternative should resemble. */
export type Likeness = { words: readonly string[]; cuisines: ReadonlySet<string>; restaurantId?: string; price?: number; spice?: number };

export const likenessOf = ({ dish, restaurant }: Listing): Likeness => ({
  words: baseWords(dish.name), cuisines: new Set([restaurant.cuisine]), restaurantId: restaurant.id, price: dish.price, spice: dish.spiceLevel,
});

/** The safe dishes that are most like what was asked for, the same restaurant first, one per dish name. */
export function rankAlternatives(pool: readonly Listing[], like: Likeness, constraints: Constraints, limit = 3): Alternative[] {
  const score = ({ dish, restaurant }: Listing) => {
    const name = baseWords(dish.name);
    const shared = like.words.filter((w) => name.includes(w)).length;
    return (restaurant.id === like.restaurantId ? 100 : 0) + shared * 10 + (like.cuisines.has(restaurant.cuisine) ? 5 : 0)
      - (like.spice === undefined ? 0 : Math.abs(like.spice - dish.spiceLevel)) - (like.price === undefined ? 0 : Math.abs(like.price - dish.price) / 100)
      + dish.rating / 10;
  };
  const seen = new Set<string>();
  return pool
    .filter((l) => l.restaurant.isOpen && checkDish(l.dish, constraints).allowed)
    .map((l) => ({ l, s: score(l) }))
    .sort((a, b) => b.s - a.s || a.l.dish.id.localeCompare(b.l.dish.id))
    .filter(({ l }) => {
      const key = baseWords(l.dish.name).join(' ');
      return !seen.has(key) && Boolean(seen.add(key));
    })
    .slice(0, limit)
    .map(({ l }) => ({
      dish_id: l.dish.id, name: l.dish.name, price: l.dish.price, spice_level: l.dish.spiceLevel,
      restaurant_id: l.restaurant.id, restaurant_name: l.restaurant.name,
    }));
}

export const openInCity = (city: string) => and(eq(restaurants.city, city), eq(restaurants.isOpen, true));
