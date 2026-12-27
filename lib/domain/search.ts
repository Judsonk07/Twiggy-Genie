import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { dishes, restaurants } from '@/lib/db/schema';
import { distanceTo, findListings, getRestaurant, rankAlternatives, type Alternative, type Listing } from './catalog';
import { constraintsInForce } from './constraints';
import type { Ctx } from './context';
import { invalidInput } from './errors';
import {
  allergenLabel, checkDish, dietLabel, normaliseAllergens, normaliseDiet, tighten, type Allergen, type Constraints,
} from './guardrails';
import { readConstraints } from './language';
import { getProfile, type Profile } from './profile';
import { describeRestaurant, rupees, words } from './text';

export const SORTS = ['relevance', 'rating', 'price', 'eta'] as const;

export type SearchInput = {
  query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_rating?: number; max_eta_minutes?: number;
  min_spice?: number; max_spice?: number; exclude_allergens?: string[]; diet?: string; include_closed?: boolean;
  sort_by?: (typeof SORTS)[number]; limit?: number;
};

/** What "spicy" and "light" mean. */
export const SPICY = { min: 4, fallbackMin: 3 } as const;
export const LIGHT = { max: 2 } as const;

const FILLER = new Set(('food dish meal item something anything some the a an and or of with for in from me i im am want need please order get find show give '
  + 'good best nice tasty lunch dinner breakfast brunch snack restaurant place near nearby my to eat kuch khana chahiye mujhe under ke andar that arrive').split(' '));
const SPICY_WORDS = new Set(['spicy', 'teekha', 'tikha', 'hot', 'masaledar']);
const NOT_SPICY = /\b(?:less|not|non|no|kam)[ -]+(?:(?:too|so|very|that|extra|overly|super|zyada|bahut)[ -]+)?(?:spicy|spice|teekha|tikha|hot|masaledar)\b|\b(?:(?:zyada|bahut)[ -]+)?(?:spicy|teekha|tikha|masaledar)[ -]+(?:nahi|nahin|mat)\b/gi;
const LIGHT_WORDS = new Set(['light', 'mild']);
const CUISINE_ALIASES: Record<string, string> = { sweet: 'dessert', mithai: 'dessert', meetha: 'dessert' };

type Match = Listing & { eta: number; travel: number; distanceKm: number };

type Filters = {
  constraints: Constraints; tokens: string[]; phrase: string; cuisine: string | null;
  maxPrice?: number; minRating?: number; maxEta?: number; minSpice?: number; maxSpice?: number; includeClosed: boolean;
};

const startsAny = (haystack: readonly string[], token: string) => haystack.some((w) => w.startsWith(token));

function matchCuisine(input: string | undefined, known: readonly string[]): { cuisine: string | null; unknown: string | null } {
  const asked = words(input ?? '').filter((w) => !FILLER.has(w)).map((w) => CUISINE_ALIASES[w] ?? w);
  if (asked.length === 0) return { cuisine: null, unknown: null };
  const cuisine = known.find((c) => asked.every((a) => startsAny(words(c), a)) || words(c).every((w) => asked.includes(w)));
  return { cuisine: cuisine ?? null, unknown: cuisine ? null : (input ?? '').replace(/[^\p{L}\p{N} -]/gu, '').slice(0, 40) };
}

/** 'restaurant' when the query names one; 'dish' when it matches a dish or cuisine; 'name' when only the restaurant's name matches. */
function textMatch(l: Listing, f: Filters): 'restaurant' | 'dish' | 'name' | null {
  if (f.tokens.length === 0) return 'dish';
  const nameWords = words(l.restaurant.name);
  const nameWithoutNumber = nameWords.filter((w) => !/^\d+$/.test(w));
  const itemWords = [...words(l.dish.name), ...words(l.restaurant.cuisine)];
  const askedNumber = f.tokens.find((t) => /^\d+$/.test(t));
  const ownNumber = nameWords.find((w) => /^\d+$/.test(w));
  const named = nameWithoutNumber.length > 1 && ` ${f.phrase} `.includes(` ${nameWithoutNumber.join(' ')} `) && (!askedNumber || askedNumber === ownNumber);
  if (named) {
    const rest = f.tokens.filter((t) => !nameWords.includes(t));
    if (rest.every((t) => startsAny(itemWords, t))) return 'restaurant';
  }
  if (f.tokens.every((t) => startsAny(itemWords, t))) return 'dish';
  if (f.tokens.every((t) => startsAny(nameWords, t))) return 'name';
  return null;
}

/** Keeps only the strongest kind of text match, so "biryani" does not return a dessert shop called "Biryani Hub". */
function strongest<T extends Listing>(rows: readonly T[], f: Filters): { rows: T[]; kind: 'restaurant' | 'dish' | 'name' | null } {
  const tagged = rows.map((row) => ({ row, kind: textMatch(row, f) }));
  for (const kind of ['restaurant', 'dish', 'name'] as const) {
    const hit = tagged.filter((t) => t.kind === kind);
    if (hit.length) return { rows: hit.map((t) => t.row), kind };
  }
  return { rows: [], kind: null };
}

const withEta = (l: Listing, p: Profile): Match => {
  const { distanceKm, travel } = distanceTo(l.restaurant, p);
  return { ...l, distanceKm, travel, eta: l.dish.prepMinutes + travel };
};

const within = {
  price: (m: Match, f: Filters) => f.maxPrice === undefined || m.dish.price <= f.maxPrice,
  spice: (m: Match, f: Filters) => m.dish.spiceLevel >= (f.minSpice ?? 0) && m.dish.spiceLevel <= (f.maxSpice ?? 5),
  eta: (m: Match, f: Filters) => f.maxEta === undefined || m.eta <= f.maxEta,
  rating: (m: Match, f: Filters) => f.minRating === undefined || m.restaurant.rating >= f.minRating,
};

const fitsLimits = (m: Match, f: Filters, skip?: keyof typeof within) => (Object.keys(within) as (keyof typeof within)[]).every((k) => k === skip || within[k](m, f));

const nameOnlyNote = (city: string, f: Filters) =>
  `No ${f.cuisine ? `${f.cuisine} dish` : 'dish or cuisine'} in ${city} matches "${f.tokens.join(' ')}". These restaurants only have it in their name. Check that the dishes are what the user wants.`;

const describeAlternatives = (list: readonly Alternative[]) =>
  list.map((a) => `${a.name} (${a.dish_id}, ${rupees(a.price)}, ${a.restaurant_name})`).join('; ');

function removedNote(removed: readonly Match[], f: Filters): string | null {
  if (removed.length === 0) return null;
  const byAllergen = new Set<Allergen>();
  let byDiet = 0;
  for (const m of removed) {
    for (const r of checkDish(m.dish, f.constraints).reasons) {
      if (r.code === 'ALLERGEN_BLOCKED') byAllergen.add(r.allergen);
      else byDiet += 1;
    }
  }
  const why = [
    byAllergen.size ? `contain ${[...byAllergen].map(allergenLabel).join(' or ')}, which this user must avoid` : null,
    byDiet ? `do not fit a ${dietLabel[f.constraints.diet]} diet` : null,
  ].filter(Boolean).join(', or ');
  return `${removed.length} matching ${removed.length === 1 ? 'dish was' : 'dishes were'} left out because they ${why}.`;
}

export async function searchRestaurants(ctx: Ctx, userId: string, input: SearchInput) {
  const profile = await getProfile(ctx.db, userId);
  const said = readConstraints(input.query ?? '');
  const current = await constraintsInForce(ctx.db, profile);
  const notes: string[] = current.note ? [current.note] : [];

  let constraints = tighten(current.constraints, { diet: input.diet ? normaliseDiet(input.diet) : null, allergens: normaliseAllergens(input.exclude_allergens) });
  constraints = tighten(constraints, { diet: said.diet, allergens: said.allergens });
  if (input.veg_only) constraints = tighten(constraints, { diet: 'veg' });

  const mildText = said.rest.replace(NOT_SPICY, ' mild ');
  const rawTokens = words(mildText);
  const saysSpicy = rawTokens.some((t) => SPICY_WORDS.has(t));
  const saysLight = rawTokens.some((t) => LIGHT_WORDS.has(t));
  const tokens = rawTokens.filter((t) => !FILLER.has(t) && !SPICY_WORDS.has(t) && !LIGHT_WORDS.has(t)).map((t) => CUISINE_ALIASES[t] ?? t);

  const cuisineRows = await ctx.db.selectDistinct({ city: restaurants.city, cuisine: restaurants.cuisine }).from(restaurants);
  const known = [...new Set(cuisineRows.map((r) => r.cuisine))].sort();
  const here = cuisineRows.filter((r) => r.city === profile.city).map((r) => r.cuisine).sort();
  const asked = matchCuisine(input.cuisine, known);

  if (input.min_spice !== undefined && input.max_spice !== undefined && input.min_spice > input.max_spice) {
    throw invalidInput('min_spice cannot be higher than max_spice.', 'Swap them, or send only one of the two.');
  }
  // A number that was sent wins over a word in the query that says the opposite.
  const maxSpice = input.max_spice ?? (saysLight && (input.min_spice ?? 0) <= LIGHT.max ? LIGHT.max : undefined);
  const fromWord = saysSpicy && input.min_spice === undefined && (maxSpice ?? 5) >= SPICY.min;

  const filters: Filters = {
    constraints, tokens, phrase: rawTokens.join(' '), cuisine: asked.cuisine, includeClosed: input.include_closed ?? false,
    maxPrice: input.max_price ?? said.maxPrice ?? undefined, minRating: input.min_rating, maxEta: input.max_eta_minutes ?? said.maxEta ?? undefined,
    minSpice: input.min_spice ?? (fromWord ? SPICY.min : undefined), maxSpice,
  };

  const run = async (f: Filters): Promise<{ safe: Match[]; removed: Match[]; kind: ReturnType<typeof strongest>['kind'] }> => {
    if (asked.unknown || (f.cuisine && !here.includes(f.cuisine))) return { safe: [], removed: [], kind: null };
    // Plain column filters run in SQL. Diet and allergens stay in checkDish, the single source of truth. With words to match,
    // price and spice wait until the kind of match is known. Otherwise they could hide every real dosa and leave only a shop called "Dosa …".
    const limitsInSql = f.tokens.length === 0;
    const rows = await findListings(ctx.db, and(
      eq(restaurants.city, profile.city),
      f.includeClosed ? undefined : eq(restaurants.isOpen, true),
      f.cuisine ? eq(restaurants.cuisine, f.cuisine) : undefined,
      !limitsInSql || f.maxPrice === undefined ? undefined : lte(dishes.price, f.maxPrice),
      !limitsInSql || f.minSpice === undefined ? undefined : gte(dishes.spiceLevel, f.minSpice),
      !limitsInSql || f.maxSpice === undefined ? undefined : lte(dishes.spiceLevel, f.maxSpice),
    ));
    const { rows: matched, kind } = strongest(rows, f);
    const fitting = matched.map((l) => withEta(l, profile)).filter((m) => fitsLimits(m, f));
    return { safe: fitting.filter((m) => checkDish(m.dish, constraints).allowed), removed: fitting.filter((m) => !checkDish(m.dish, constraints).allowed), kind };
  };

  let result = await run(filters);
  if (result.safe.length === 0 && fromWord) {
    const milder = await run({ ...filters, minSpice: SPICY.fallbackMin });
    if (milder.safe.length) {
      result = milder;
      filters.minSpice = SPICY.fallbackMin;
      notes.push('Nothing with spice level 4 or 5 matched, so these are medium-spicy dishes (level 3). Tell the user.');
    }
  }

  if (result.safe.length === 0) notes.push(...await explainNothing(ctx, profile, filters, input, asked.unknown, here));
  else {
    const note = removedNote(result.removed, filters);
    if (note) notes.push(note);
    if (result.kind === 'name') notes.push(nameOnlyNote(profile.city, filters));
  }

  const groups = Map.groupBy(result.safe, (m) => m.restaurant.id);
  const sort = input.sort_by ?? 'relevance';
  const list = [...groups.values()].map((matches) => {
    const sorted = matches.sort((a, b) =>
      (sort === 'price' ? a.dish.price - b.dish.price : sort === 'eta' ? a.eta - b.eta : b.dish.rating - a.dish.rating)
      || a.dish.price - b.dish.price || a.dish.id.localeCompare(b.dish.id));
    const best = sorted[0]!;
    const r = best.restaurant;
    const rank = sort === 'price' ? best.dish.price : sort === 'eta' ? best.eta : sort === 'rating' ? -r.rating : -(r.rating + best.dish.rating);
    return {
      rank,
      view: {
        id: r.id, name: r.name, description: describeRestaurant(r), cuisine: r.cuisine, rating: r.rating, price_band: r.priceBand, is_open: r.isOpen, open_hours: r.openHours,
        distance_km: best.distanceKm, travel_minutes: best.travel, matching_dish_count: sorted.length,
        matching_dishes: sorted.slice(0, 5).map((m) => ({
          id: m.dish.id, name: m.dish.name, price: m.dish.price, spice: m.dish.spiceLevel, spice_level: m.dish.spiceLevel, veg_type: m.dish.vegType, rating: m.dish.rating,
          allergens: m.dish.allergens, eta_minutes: m.eta,
        })),
      },
    };
  }).sort((a, b) => a.rank - b.rank || a.view.id.localeCompare(b.view.id));

  return {
    restaurants: list.slice(0, input.limit ?? 10).map((x) => x.view),
    total: list.length,
    total_dishes: result.safe.length,
    applied_constraints: {
      city: profile.city, diet: constraints.diet, exclude_allergens: constraints.allergens, cuisine: filters.cuisine, query: tokens.join(' ') || null,
      max_price: filters.maxPrice ?? null, min_rating: filters.minRating ?? null, max_eta_minutes: filters.maxEta ?? null,
      min_spice: filters.minSpice ?? null, max_spice: filters.maxSpice ?? null, include_closed: filters.includeClosed,
    },
    notes,
  };
}
export type SearchResult = Awaited<ReturnType<typeof searchRestaurants>>;

/** Explains an empty result with facts from the database, checking the filters one at a time. */
async function explainNothing(ctx: Ctx, profile: Profile, f: Filters, input: SearchInput, unknownCuisine: string | null, here: string[]): Promise<string[]> {
  const city = profile.city;
  if (unknownCuisine) return [`Twiggy has no "${unknownCuisine}" cuisine. Cuisines in ${city}: ${here.join(', ')}.`];
  const all = (await findListings(ctx.db, eq(restaurants.city, city))).map((l) => withEta(l, profile));
  const notes: string[] = [];
  const suggest = (cuisines: Iterable<string> = []) => {
    // Alternatives respect the limits the user gave; if nothing fits those, fall back to safety only and show the price.
    const fits = all.filter((m) => within.price(m, f) && within.eta(m, f) && within.spice(m, f));
    const like = { words: f.tokens, cuisines: new Set(cuisines) };
    const found = rankAlternatives(fits, like, f.constraints);
    const list = found.length ? found : rankAlternatives(all, like, f.constraints);
    if (list.length) notes.push(`Closest safe dishes that are available: ${describeAlternatives(list)}. Offer one; do not add it unless the user agrees.`);
  };

  if (f.cuisine && !here.includes(f.cuisine)) {
    notes.push(`There are no ${f.cuisine} restaurants in ${city}. Cuisines in ${city}: ${here.join(', ')}.`);
    suggest();
    return notes;
  }
  const inCuisine = f.cuisine ? all.filter((m) => m.restaurant.cuisine === f.cuisine) : all;
  const { rows: matched, kind } = strongest(inCuisine, f);
  if (kind === 'name') notes.push(nameOnlyNote(city, f));
  if (matched.length === 0) {
    notes.push(`Nothing called "${f.tokens.join(' ')}" exists in ${city}${f.cuisine ? ` under ${f.cuisine}` : ''}. Cuisines in ${city}: ${here.join(', ')}.`);
    const nameTokens = f.tokens.filter((t) => !/^\d+$/.test(t));
    const similar = [...new Map(all.filter((m) => m.restaurant.isOpen).map((m) => [m.restaurant.id, m.restaurant])).values()]
      .map((r) => ({ r, shared: words(r.name).filter((w) => nameTokens.includes(w)).length })).filter((x) => x.shared > 0)
      .sort((a, b) => b.shared - a.shared || b.r.rating - a.r.rating).slice(0, 4);
    if (similar.length) notes.push(`Restaurants with a similar name: ${similar.map(({ r }) => `${r.name} (${r.id}, ${r.cuisine})`).join('; ')}. They are different restaurants; ask before using one.`);
    suggest();
    return notes;
  }
  const open = f.includeClosed ? matched : matched.filter((m) => m.restaurant.isOpen);
  if (open.length === 0) {
    const names = [...new Set(matched.map((m) => m.restaurant.name))].slice(0, 3).join(', ');
    notes.push(`The only matches are at restaurants that are closed right now: ${names}.`);
    suggest(matched.map((m) => m.restaurant.cuisine));
    return notes;
  }
  const safe = open.filter((m) => checkDish(m.dish, f.constraints).allowed);
  if (safe.length === 0) {
    const note = removedNote(open, f);
    if (note) notes.push(note);
    suggest(open.map((m) => m.restaurant.cuisine));
    return notes;
  }
  const relaxed = (skip: keyof typeof within) => safe.filter((m) => fitsLimits(m, f, skip));
  const byPrice = relaxed('price');
  if (f.maxPrice !== undefined && byPrice.length) {
    const cheapest = byPrice.reduce((a, b) => (b.dish.price < a.dish.price ? b : a));
    notes.push(`Nothing safe matches at ${rupees(f.maxPrice)} or less. The cheapest safe match is ${cheapest.dish.name} (${cheapest.dish.id}) at ${rupees(cheapest.dish.price)}.`);
  }
  const byEta = relaxed('eta');
  if (f.maxEta !== undefined && byEta.length) {
    const fastest = byEta.reduce((a, b) => (b.eta < a.eta ? b : a));
    notes.push(`Nothing safe matches within ${f.maxEta} minutes. The fastest safe match is ${fastest.dish.name} (${fastest.dish.id}) in ${fastest.eta} minutes.`);
  }
  const bySpice = relaxed('spice');
  if ((f.minSpice !== undefined || f.maxSpice !== undefined) && bySpice.length) {
    const levels = [...new Set(bySpice.map((m) => m.dish.spiceLevel))].sort();
    notes.push(`No safe match has that spice level. Available spice levels: ${levels.join(', ')}.`);
  }
  const byRating = relaxed('rating');
  if (input.min_rating !== undefined && byRating.length) {
    notes.push(`No matching restaurant is rated ${input.min_rating} or higher. The best is ${Math.max(...byRating.map((m) => m.restaurant.rating))}.`);
  }
  if (notes.length === (kind === 'name' ? 1 : 0)) notes.push(`${safe.length} safe dishes match the words, but none fits all the limits together. Relax the price, time, spice or rating limit.`);
  suggest(safe.map((m) => m.restaurant.cuisine));
  return notes;
}

export async function getMenu(ctx: Ctx, userId: string, input: { restaurant_id: string; query?: string; max_price?: number; safe_only?: boolean }) {
  const [profile, restaurant] = await Promise.all([getProfile(ctx.db, userId), getRestaurant(ctx.db, input.restaurant_id)]);
  const { constraints, note } = await constraintsInForce(ctx.db, profile);
  const rows = await findListings(ctx.db, and(
    inArray(dishes.restaurantId, [restaurant.id]),
    input.max_price === undefined ? undefined : lte(dishes.price, input.max_price),
  ));
  const tokens = words(input.query ?? '');
  const deliverable = restaurant.city === profile.city;
  const { distanceKm, travel } = distanceTo(restaurant, profile);
  const menu = rows
    .filter((l) => tokens.every((t) => startsAny(words(l.dish.name), t)))
    .map(({ dish }) => {
      const check = checkDish(dish, constraints);
      return {
        id: dish.id, name: dish.name, veg_type: dish.vegType, jain_friendly: dish.jainFriendly, spice_level: dish.spiceLevel, allergens: dish.allergens,
        price: dish.price, prep_minutes: dish.prepMinutes, rating: dish.rating, eta_minutes: deliverable ? dish.prepMinutes + travel : null,
        safe_for_you: check.allowed, blocked_reasons: check.reasons.map((r) => r.message),
      };
    })
    .filter((d) => !input.safe_only || d.safe_for_you);
  const notes: string[] = note ? [note] : [];
  if (!restaurant.isOpen) notes.push(`${restaurant.name} is closed right now and cannot take orders.`);
  if (!deliverable) notes.push(`${restaurant.name} is in ${restaurant.city}. It cannot deliver to ${profile.city}.`);
  return {
    restaurant: {
      id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine, description: describeRestaurant(restaurant), rating: restaurant.rating,
      price_band: restaurant.priceBand, is_open: restaurant.isOpen, open_hours: restaurant.openHours,
      distance_km: distanceKm, travel_minutes: deliverable ? travel : null, deliverable,
    },
    dishes: menu,
    notes,
  };
}
export type MenuResult = Awaited<ReturnType<typeof getMenu>>;

/** Applies further constraints to a menu that was already judged, for rules that are known to the chat but not yet to a cart. */
export function tightenMenu(menu: MenuResult, constraints: Constraints, safeOnly: boolean): MenuResult {
  const judged = menu.dishes.map((d) => {
    const check = checkDish({ vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens }, constraints);
    return { ...d, safe_for_you: d.safe_for_you && check.allowed, blocked_reasons: [...new Set([...d.blocked_reasons, ...check.reasons.map((r) => r.message)])] };
  });
  return { ...menu, dishes: safeOnly ? judged.filter((d) => d.safe_for_you) : judged };
}
