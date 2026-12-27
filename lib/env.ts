const LOCAL_SECRET = 'twiggy-local-development-secret-not-for-production';

const isProduction = () => process.env.NODE_ENV === 'production';
export const localDbAllowed = () => !isProduction() || process.env.ALLOW_LOCAL_DB === '1';

/** Called once at startup (instrumentation.ts). Throws a readable message when production is misconfigured. */
export function assertEnv(): void {
  const missing: string[] = [];
  if (!process.env.DATABASE_URL && !localDbAllowed()) missing.push('DATABASE_URL (Postgres connection string)');
  if (isProduction()) {
    if ((process.env.AUTH_SECRET ?? '').length < 32) missing.push('AUTH_SECRET (at least 32 characters)');
    if (!process.env.APP_URL) missing.push('APP_URL (public address of this app)');
  }
  if (missing.length) {
    throw new Error(`Twiggy Genie cannot start. Missing environment variables:\n  - ${missing.join('\n  - ')}\nSee .env.example.`);
  }
}

export function authSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (secret && secret.length >= 32) return new TextEncoder().encode(secret);
  if (isProduction()) throw new Error('AUTH_SECRET must be set to at least 32 characters in production.');
  return new TextEncoder().encode(LOCAL_SECRET);
}

/** Never derived from request headers: Genie sends a credential to this address. */
export function appUrl(): string {
  const configured = process.env.APP_URL?.trim().replace(/\/+$/, '');
  return configured || `http://localhost:${process.env.PORT ?? 3000}`;
}
