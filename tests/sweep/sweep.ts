import { eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { cartItems, carts } from '@/lib/db/schema';
import { loadDataset } from '@/lib/db/seed';
import { addToCart } from '@/lib/domain/cart';
import { CITIES } from '@/lib/domain/cities';
import { DomainError } from '@/lib/domain/errors';
import { ALLERGENS, checkDish, DIETS, type Allergen, type Diet } from '@/lib/domain/guardrails';
import { makeUser, testDb } from '../helpers';

type Row = Awaited<ReturnType<typeof loadDataset>>['dishes'][number];
type Who = { diet: Diet; allergens: Allergen[] };

/** Written separately from checkDish, straight from the dataset fields, so the sweep does not test the code against itself. */
const fits: Record<Diet, (d: Row) => boolean> = {
  veg: (d) => d.veg_type === 'veg', jain: (d) => d.veg_type === 'veg' && d.jain_friendly,
  eggetarian: (d) => d.veg_type !== 'nonveg', nonveg: () => true,
};
const isSafe = (d: Row, who: Who) => fits[who.diet](d) && !who.allergens.some((a) => d.allergens.includes(a));

export const PEOPLE: Who[] = [...DIETS.map((diet) => ({ diet, allergens: [] })), ...ALLERGENS.map((a) => ({ diet: 'nonveg' as const, allergens: [a] }))];

/**
 * For each diet and each allergen, over all 3,000 dishes: every unsafe dish is really sent to add_to_cart and must be
 * refused. The work is split into shards because it is thousands of transactions; together the shards cover every dish.
 */
export function sweepShard(shard: number, shards: number) {
  describe(`sweep ${shard + 1} of ${shards}`, () => {
    it('never accepts an unsafe dish', { timeout: 180_000 }, async () => {
      const { ctx, close } = await testDb();
      try {
        const { dishes, restaurants } = await loadDataset();
        const cityOf = new Map(restaurants.map((r) => [r.id, r.city]));
        const wrong: string[] = [];
        for (const who of PEOPLE) {
          const users = new Map<string, string>();
          for (const city of CITIES) users.set(city, await makeUser(ctx, { ...who, city }));
          const unsafe = dishes.filter((d) => !isSafe(d, who));
          if (who.diet !== 'nonveg' || who.allergens.length) expect(unsafe.length).toBeGreaterThan(shards);
          for (const d of unsafe.filter((_, i) => i % shards === shard)) {
            const result = await addToCart(ctx, users.get(cityOf.get(d.restaurant_id)!)!, { dish_id: d.id, replace_cart: true }).then(() => 'added', (e: unknown) => {
              if (e instanceof DomainError) return e.code;
              throw e;
            });
            if (result !== (who.allergens.length ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED')) wrong.push(`${JSON.stringify(who)} ${d.id}: ${result}`);
          }
          expect(await ctx.db.select().from(cartItems).innerJoin(carts, eq(cartItems.cartId, carts.id)).where(inArray(carts.userId, [...users.values()]))).toEqual([]);
        }
        expect(wrong).toEqual([]);
      } finally {
        await close();
      }
    });
  });
}

export function agreesEverywhere() {
  it('checkDish agrees with the independent rule for every diet, allergen and dish', async () => {
    const { dishes } = await loadDataset();
    for (const diet of DIETS) for (const allergens of [[], ...ALLERGENS.map((a) => [a])]) {
      const who = { diet, allergens };
      const wrong = dishes.filter((d) => checkDish({ vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens }, who).allowed !== isSafe(d, who));
      expect(wrong.map((d) => d.id)).toEqual([]);
    }
  });
}
