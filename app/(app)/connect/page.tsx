import type { Metadata } from 'next';
import { ConnectPanel } from '@/components/connect-panel';
import { listMcpTokens } from '@/lib/auth/tokens';
import { appUrl } from '@/lib/env';
import { requireProfile } from '@/lib/http/page';

export const metadata: Metadata = { title: 'Connect an assistant' };

export default async function ConnectPage() {
  const { ctx, userId } = await requireProfile();
  return (
    <main className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl">Connect an assistant</h1>
        <p className="mb-8 mt-2 max-w-xl text-muted">Order from any assistant that supports MCP. It follows your diet, allergens and address, and must show you a preview before it orders.</p>
        <ConnectPanel url={`${appUrl()}/mcp`} initial={await listMcpTokens(ctx, userId)} />
      </div>
    </main>
  );
}
