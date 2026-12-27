import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/auth-form';
import { pageUser } from '@/lib/http/page';

export const metadata: Metadata = { title: 'Sign up' };

export default async function Page() {
  if ((await pageUser()).userId) redirect('/chat');
  return <AuthForm mode="signup" />;
}
