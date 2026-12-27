import Link from 'next/link';
import { Logo } from '@/components/ui/icons';

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
        <Link href="/" aria-label="Twiggy home"><Logo /></Link>
        <nav className="flex items-center gap-1 text-sm font-semibold sm:gap-3">
          <Link href="/login" className="rounded-lg px-3 py-2.5 hover:bg-sunk">Log in</Link>
          <Link href="/signup" className="btn-main !px-4">Sign up</Link>
        </nav>
      </header>
      {children}
    </div>
  );
}
