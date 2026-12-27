import path from 'node:path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { localDbAllowed } from '@/lib/env';
import * as schema from './schema';

/** Common type of the postgres-js driver, the PGlite driver and their transactions. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const MIGRATIONS = path.join(process.cwd(), 'lib', 'db', 'migrations');

export async function openPostgres(url: string): Promise<{ db: Db; migrate: () => Promise<void>; close: () => Promise<void> }> {
  const [{ default: postgres }, { drizzle }, { migrate }] = await Promise.all([
    import('postgres'), import('drizzle-orm/postgres-js'), import('drizzle-orm/postgres-js/migrator'),
  ]);
  // Transaction-mode poolers (Neon, Supabase) do not support prepared statements.
  const client = postgres(url, { prepare: false, max: 5, idle_timeout: 20, connect_timeout: 10, onnotice: () => undefined });
  const db = drizzle(client, { schema });
  return { db, migrate: () => migrate(db, { migrationsFolder: MIGRATIONS }), close: () => client.end() };
}

/** `dir` undefined means in memory. */
export async function openPglite(dir?: string): Promise<{ db: Db; close: () => Promise<void> }> {
  const [{ PGlite }, { drizzle }, { migrate }, { seed }, fs] = await Promise.all([
    import('@electric-sql/pglite'), import('drizzle-orm/pglite'), import('drizzle-orm/pglite/migrator'),
    import('./seed'), import('node:fs/promises'),
  ]);
  if (dir) await fs.mkdir(dir, { recursive: true });
  const client = await PGlite.create(dir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await seed(db);
  return { db, close: () => client.close() };
}

const holder = globalThis as typeof globalThis & { __twiggyDb?: Promise<Db> };

/** One connection per process. PGlite is migrated and seeded on first use; real Postgres through `npm run db:setup`. */
export function getDb(): Promise<Db> {
  holder.__twiggyDb ??= open().catch((error: unknown) => {
    holder.__twiggyDb = undefined;
    throw error;
  });
  return holder.__twiggyDb;
}

async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) return (await openPostgres(url)).db;
  if (!localDbAllowed()) throw new Error('DATABASE_URL must be set in production.');
  const dir = process.env.PGLITE_DIR ?? path.join(process.cwd(), '.data', 'pg');
  return (await openPglite(dir === 'memory' ? undefined : dir)).db;
}
