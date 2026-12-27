import { openPglite, openPostgres } from '@/lib/db/client';
import { seed } from '@/lib/db/seed';

try {
  process.loadEnvFile('.env.local');
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const url = process.env.DATABASE_URL;
if (url) {
  const pg = await openPostgres(url);
  await pg.migrate();
  console.log('Postgres migrated and seeded:', await seed(pg.db));
  await pg.close();
} else {
  // Opening PGlite migrates and seeds. Stop the dev server first: the folder allows one process.
  const lite = await openPglite(process.env.PGLITE_DIR ?? '.data/pg');
  console.log('PGlite migrated and seeded:', await seed(lite.db));
  await lite.close();
}
