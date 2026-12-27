import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { bearerUser } from '@/lib/auth/tokens';
import type { Ctx } from '@/lib/domain/context';
import { registerTools, SERVER_INSTRUCTIONS } from './tools';

type GetCtx = () => Promise<Ctx>;

// The factory runs once per request, so per-user state is never shared.
const createHandler = (getCtx: GetCtx) => createMcpHandler(async (ctx) => {
  const userId = ctx.authInfo?.extra?.userId;
  if (typeof userId !== 'string') throw new Error('The MCP handler was called without an authenticated user.');
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' }, { instructions: SERVER_INSTRUCTIONS });
  registerTools(server, await getCtx(), userId);
  return server;
});

/**
 * Browser clients such as MCP Inspector may call from any origin. That is safe because the only credential is the
 * Authorization header, which a page has to know; cookies are never read here and credentials are not allowed.
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate',
  'Access-Control-Max-Age': '86400',
};
const ALLOWED_HEADERS = 'Authorization, Content-Type, Accept, Last-Event-ID, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name';

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Only browsers send Origin. A malformed or opaque one ("null") is refused; clients without it are fine. */
function badOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  return origin !== null && !(URL.canParse(origin) && /^https?:$/.test(new URL(origin).protocol));
}

/** The complete /mcp endpoint as a fetch function. The route uses it, and tests can serve it with their own database. */
export function mcpEndpoint(getCtx: GetCtx): (req: Request) => Promise<Response> {
  const handler = createHandler(getCtx);
  return async (req) => {
    if (badOrigin(req)) return withCors(Response.json({ error: 'forbidden_origin' }, { status: 403 }));
    const auth = await bearerUser(await getCtx(), req);
    if (!auth) return withCors(Response.json({ error: 'unauthorized' }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } }));
    return withCors(await handler.fetch(req, { authInfo: { token: auth.token, clientId: auth.userId, scopes: [], extra: { userId: auth.userId } } }));
  };
}

export function mcpPreflight(req: Request): Response {
  const asked = req.headers.get('access-control-request-headers');
  // Echoes MCP header names we do not know yet, but only plain header tokens.
  const extra = (asked ?? '').split(',').map((h) => h.trim()).filter((h) => /^mcp-[a-z0-9-]+$/i.test(h));
  return withCors(new Response(null, { status: 204, headers: { 'Access-Control-Allow-Headers': [...new Set([ALLOWED_HEADERS, ...extra])].join(', '), Vary: 'Access-Control-Request-Headers' } }));
}
