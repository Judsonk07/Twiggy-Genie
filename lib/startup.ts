import { assertEnv } from './env';

/** Stops a misconfigured production server at once instead of failing on the first request. */
export function checkStartup(): void {
  try {
    assertEnv();
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
