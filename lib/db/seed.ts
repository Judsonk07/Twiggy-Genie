import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { ALLERGENS } from '@/lib/domain/guardrails';
import type { Db } from './client';
import { dishes, restaurants } from './schema';

const EXPECTED = { restaurants: 120, dishes: 3000 };

const restaurantRow = z.object({
  id: z.string().regex(/^R\d{3}$/), name: z.string().min(1), city: z.string().min(1), cuisine: z.string().min(1),
  description: z.string(), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5), open_hours: z.string(), is_open: z.boolean(), price_band: z.int().min(1).max(4),
});
const dishRow = z.object({
  id: z.string().regex(/^D\d{4}$/), restaurant_id: z.string(), name: z.string().min(1), veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  // The dataset README says 1 to 5, but the data contains 0.
  spice_level: z.int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)), price: z.int().positive(), prep_minutes: z.int().positive(), rating: z.number().min(0).max(5),
});

const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(path.join(process.cwd(), 'data', file), 'utf8'));

export async function loadDataset() {
  const r = z.array(restaurantRow).parse(await readJson('restaurants.json'));
  const d = z.array(dishRow).parse(await readJson('dishes.json'));
  if (r.length !== EXPECTED.restaurants || d.length !== EXPECTED.dishes) {
    throw new Error(`Dataset has ${r.length} restaurants and ${d.length} dishes; expected ${EXPECTED.restaurants} and ${EXPECTED.dishes}.`);
  }
  const ids = new Set(r.map((x) => x.id));
  if (ids.size !== r.length || new Set(d.map((x) => x.id)).size !== d.length) throw new Error('Dataset contains duplicate ids.');
  const orphan = d.find((x) => !ids.has(x.restaurant_id));
  if (orphan) throw new Error(`Dish ${orphan.id} points to a missing restaurant ${orphan.restaurant_id}.`);
  return { restaurants: r, dishes: d };
}

/** `set` clause that takes every non-id column from the row being inserted. */
function fromExcluded(columns: Record<string, PgColumn>): Record<string, SQL> {
  return Object.fromEntries(Object.entries(columns).filter(([, c]) => c.name !== 'id').map(([key, c]) => [key, sql.raw(`excluded."${c.name}"`)]));
}

export async function counts(db: Db) {
  const count = async (table: PgTable) => (await db.select({ n: sql<number>`count(*)::int` }).from(table))[0]?.n ?? 0;
  return { restaurants: await count(restaurants), dishes: await count(dishes) };
}

/** Idempotent: rows are upserted by dataset id. */
export async function seed(db: Db): Promise<{ restaurants: number; dishes: number }> {
  const data = await loadDataset();
  await db.transaction(async (tx) => {
    await tx.insert(restaurants).values(data.restaurants.map((r) => ({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, descriptionRaw: r.description, lat: r.lat, lng: r.lng,
      rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
    }))).onConflictDoUpdate({ target: restaurants.id, set: fromExcluded(getTableColumns(restaurants)) });
    for (let i = 0; i < data.dishes.length; i += 500) {
      await tx.insert(dishes).values(data.dishes.slice(i, i + 500).map((d) => ({
        id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level, allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
      }))).onConflictDoUpdate({ target: dishes.id, set: fromExcluded(getTableColumns(dishes)) });
    }
  });
  const result = await counts(db);
  if (result.restaurants !== EXPECTED.restaurants || result.dishes !== EXPECTED.dishes) {
    throw new Error(`After seeding, the database has ${result.restaurants} restaurants and ${result.dishes} dishes; expected ${EXPECTED.restaurants} and ${EXPECTED.dishes}.`);
  }
  return result;
}
