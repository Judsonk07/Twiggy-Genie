import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), geolocation=(self), microphone=(self)' },
];

const config: NextConfig = {
  serverExternalPackages: ['@electric-sql/pglite'],
  // Migrations are read from disk when the app runs on PGlite.
  outputFileTracingIncludes: { '/**': ['./lib/db/migrations/**', './data/*.json'] },
  // Lets a test build live beside a running dev server.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  poweredByHeader: false,
  // Keeps `next dev` from writing AGENTS.md into the project.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // MCP clients may be configured with /mcp/; serve it directly instead of redirecting.
  skipTrailingSlashRedirect: true,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default config;
