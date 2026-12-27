import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ProfileForm } from '@/components/profile-form';
import { CITIES } from '@/lib/domain/cities';
import { pageUser } from '@/lib/http/page';

export const metadata: Metadata = { title: 'Set up your profile' };

export default async function Onboarding() {
  const { userId, profile } = await pageUser();
  if (!userId) redirect('/login');
  if (profile) redirect('/chat');
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-16 pt-6">
      <h1 className="text-4xl">What should we know?</h1>
      <p className="mb-8 mt-2 text-muted">Genie and every assistant you connect will follow this, so you never have to repeat it.</p>
      <ProfileForm profile={null} cities={CITIES} next="/chat" />
    </main>
  );
}
