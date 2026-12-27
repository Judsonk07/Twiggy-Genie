import { getCtx } from '@/lib/http/context';
import { mcpEndpoint, mcpPreflight } from '@/lib/mcp/endpoint';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const serve = mcpEndpoint(getCtx);

export { serve as GET, serve as POST, serve as DELETE, mcpPreflight as OPTIONS };
