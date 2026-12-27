import type { Metadata } from 'next';
import { GroupMenu } from '@/components/group-menu';
import { Logo } from '@/components/ui/icons';
import { DomainError } from '@/lib/domain/errors';
import { viewGroup } from '@/lib/domain/group';
import { getCtx } from '@/lib/http/context';

export const metadata: Metadata = { title: 'Group order', robots: { index: false }, referrer: 'no-referrer' };
export const dynamic = 'force-dynamic';

export default async function GroupPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const group = await viewGroup(await getCtx(), token).catch((error: unknown) => {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') return null;
    throw error;
  });
  return (
    <main className="mx-auto max-w-2xl px-4 py-6">
      <Logo />
      {group?.restaurant ? <GroupMenu token={token} initial={group} /> : (
        <div className="card mt-8 p-8"><h1 className="text-2xl">This group order is closed</h1><p className="mt-2 text-muted">The link expired or the order was already placed. Ask your friend for a new one.</p></div>
      )}
    </main>
  );
}
