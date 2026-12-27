import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext { baseUrl: string }
}

const NEXT = path.join('node_modules', 'next', 'dist', 'bin', 'next');
const SOURCES = ['app', 'lib', 'components', 'data', 'next.config.ts', 'package-lock.json', 'instrumentation.ts'];

const newest = (p: string): number => (!existsSync(p) ? 0 : statSync(p).isDirectory()
  ? Math.max(0, ...readdirSync(p).map((f) => newest(path.join(p, f)))) : statSync(p).mtimeMs);

/** Starts a production build on an in-memory database. Builds first only when the sources are newer than the last build. */
export default async function setup(project: TestProject) {
  const buildId = path.join('.next', 'BUILD_ID');
  if (!existsSync(buildId) || Math.max(...SOURCES.map(newest)) > statSync(buildId).mtimeMs) {
    const build = spawnSync(process.execPath, [NEXT, 'build'], { encoding: 'utf8' });
    if (build.status !== 0) throw new Error(`next build failed:\n${build.stdout}\n${build.stderr}`);
  }
  const port = 3900 + Math.floor(Math.random() * 90);
  const baseUrl = `http://localhost:${port}`;
  const server = spawn(process.execPath, [NEXT, 'start', '-p', String(port)], {
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: '', ALLOW_LOCAL_DB: '1', PGLITE_DIR: 'memory', APP_URL: baseUrl, AUTH_SECRET: 'test-secret-test-secret-test-secret-1', ORDER_STAGE_SECONDS: '3,5,6,7', LLM_PROVIDER: '', LLM_MODEL: '' },
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (server.exitCode !== null || Date.now() > deadline) {
      server.kill();
      throw new Error(`The test server did not start:\n${log}`);
    }
    const ready = await fetch(`${baseUrl}/api/health`).then((r) => r.ok, () => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  project.provide('baseUrl', baseUrl);
  return () => { server.kill(); };
}
