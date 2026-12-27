import { createHash, randomBytes } from 'node:crypto';

/** Tokens are random and long, so a fast hash is enough. Only the hash is stored. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
export const randomToken = (prefix = ''): string => prefix + randomBytes(32).toString('base64url');
