import { AppNav } from '@/components/app-nav';
import { requireProfile } from '@/lib/http/page';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireProfile();
  return <div className="flex h-dvh flex-col"><AppNav />{children}</div>;
}
