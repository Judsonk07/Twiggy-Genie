'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, messageOf } from './ui/api';
import { ErrorNote } from './ui/notes';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signup = mode === 'signup';

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const { next } = await api<{ next: string }>(`/api/auth/${mode}`, 'POST', { email: form.get('email'), password: form.get('password') });
      router.push(next);
      router.refresh();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 pb-16 pt-8">
      <h1 className="text-4xl">{signup ? 'Create your account' : 'Welcome back'}</h1>
      <p className="mt-2 text-muted">{signup ? 'Next you will set your city, diet and allergens.' : 'Log in to order.'}</p>
      <form className="mt-8 space-y-5" onSubmit={(e) => { e.preventDefault(); void submit(new FormData(e.currentTarget)); }}>
        <label className="block font-semibold">Email
          <input className="field mt-1.5 font-normal" name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <label className="block font-semibold">Password
          <input className="field mt-1.5 font-normal" name="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={signup ? 8 : 1} maxLength={200} aria-describedby={signup ? 'pw-hint' : undefined} />
          {signup && <span id="pw-hint" className="mt-1.5 block text-sm font-normal text-muted">At least 8 characters</span>}
        </label>
        {error && <ErrorNote>{error}</ErrorNote>}
        <button className="btn-main w-full" disabled={busy}>{busy ? 'One moment…' : signup ? 'Create account' : 'Log in'}</button>
      </form>
      <p className="mt-6 text-muted">{signup ? 'Already have an account? ' : 'New to Twiggy? '}
        <Link className="font-semibold text-beet underline underline-offset-4" href={signup ? '/login' : '/signup'}>{signup ? 'Log in' : 'Sign up'}</Link>
      </p>
    </main>
  );
}
