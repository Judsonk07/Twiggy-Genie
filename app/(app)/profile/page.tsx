import type { Metadata } from 'next';
import { ProfileForm } from '@/components/profile-form';
import { CITIES } from '@/lib/domain/cities';
import { profileView } from '@/lib/domain/profile';
import { requireProfile } from '@/lib/http/page';

export const metadata: Metadata = { title: 'Profile' };

export default async function ProfilePage() {
  const { profile } = await requireProfile();
  return (
    <main className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-4 py-8">
        <h1 className="mb-6 text-3xl">Your profile</h1>
        <ProfileForm profile={profileView(profile)} cities={CITIES} />
      </div>
    </main>
  );
}
