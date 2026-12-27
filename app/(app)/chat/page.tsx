import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Chat } from '@/components/chat/chat';
import { agentConfigured } from '@/lib/agent/providers';
import { listConversations, loadMessages } from '@/lib/agent/store';
import { viewCart } from '@/lib/domain/cart';
import { DomainError } from '@/lib/domain/errors';
import { firstMessages } from '@/lib/domain/suggestions';
import { requireProfile } from '@/lib/http/page';

export const metadata: Metadata = { title: 'Chat' };

export default async function ChatPage({ searchParams }: { searchParams: Promise<{ c?: string | string[] }> }) {
  const { ctx, userId, profile } = await requireProfile();
  const { c } = await searchParams;
  const id = typeof c === 'string' ? c : null;
  const messages = id ? await loadMessages(ctx, userId, id).catch((error: unknown) => {
    if (error instanceof DomainError) redirect('/chat');
    throw error;
  }) : [];
  return (
    <Chat key={id ?? 'new'} name={profile.name.split(' ')[0] ?? profile.name} conversationId={id} initialMessages={messages} initialCart={await viewCart(ctx, userId)}
      suggestions={await firstMessages(ctx, userId)} recent={await listConversations(ctx, userId)} agentReady={agentConfigured()} />
  );
}
