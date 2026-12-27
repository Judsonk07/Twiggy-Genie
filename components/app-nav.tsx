'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api } from './ui/api';
import { Logo } from './ui/icons';

const LINKS = [['/chat', 'Chat'], ['/orders', 'Orders'], ['/connect', 'Connect'], ['/profile', 'Profile']] as const;

export function AppNav() {
  const path = usePathname();
  const router = useRouter();
  async function logout() {
    await api('/api/auth/logout', 'POST');
    router.push('/');
    router.refresh();
  }
  return (
    <header className="shrink-0 border-b border-line bg-card">
      <div className="flex h-14 items-center gap-1 px-3 sm:gap-4 sm:px-5">
        <Link href="/chat" aria-label="Twiggy home" className="hidden sm:block"><Logo /></Link>
        <nav aria-label="Main" className="flex flex-1 items-center gap-0.5 text-sm font-semibold sm:gap-1">
          {LINKS.map(([href, label]) => (
            <Link key={href} href={href} aria-current={path === href ? 'page' : undefined} className="rounded-lg px-2.5 py-2.5 hover:bg-sunk aria-[current=page]:bg-beet-soft aria-[current=page]:text-beet-dark sm:px-3">{label}</Link>
          ))}
        </nav>
        <button className="rounded-lg px-2 py-2.5 text-sm text-muted hover:bg-sunk" onClick={() => void logout()}>Log out</button>
      </div>
    </header>
  );
}
