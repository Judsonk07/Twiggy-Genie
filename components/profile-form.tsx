'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ProfileView } from '@/lib/domain/profile';
import { api, messageOf } from './ui/api';
import { ALLERGEN_LABEL, DIET_LABEL } from './ui/labels';
import { ErrorNote } from './ui/notes';

type Point = { lat: number; lng: number };
const DIET_HINT: Record<string, string> = { veg: 'No meat, fish or egg', jain: 'Only Jain-friendly dishes', eggetarian: 'Vegetarian plus egg', nonveg: 'Everything' };

export function ProfileForm({ profile, cities, next }: { profile: ProfileView | null; cities: readonly string[]; next?: string }) {
  const router = useRouter();
  // Undefined keeps what is saved, and null goes back to the city centre.
  const [location, setLocation] = useState<Point | null>();
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'saved'>('idle');

  const hasSaved = profile !== null && !profile.uses_city_centre;
  const fallback = hasSaved ? 'Nothing changes: we keep using your saved location.' : 'We will use the city centre for delivery times.';

  function locate() {
    if (!('geolocation' in navigator)) return setLocationNote(`This browser cannot share a location. ${fallback}`);
    setLocationNote('Asking your browser…');
    navigator.geolocation.getCurrentPosition(
      (p) => { setLocation({ lat: p.coords.latitude, lng: p.coords.longitude }); setLocationNote('Got it. We will check it against your city when you save.'); },
      () => { setLocation(undefined); setLocationNote(`Your location was not shared. ${fallback}`); },
      { timeout: 10_000 },
    );
  }

  async function save(form: FormData) {
    setState('busy');
    setError(null);
    try {
      const saved = await api<{ location_source: 'device' | 'city_centre' }>('/api/profile', 'PUT', {
        name: form.get('name'), city: form.get('city'), address: form.get('address'), diet: form.get('diet'), allergens: form.getAll('allergens'),
        default_budget: Number(form.get('budget')), location,
      });
      if (next) return router.push(next);
      setLocationNote(saved.location_source === 'device' ? 'Delivery times use your location.' : `Delivery times are measured from the centre of ${String(form.get('city'))}${location ? ', because your location is more than 40 km from it' : ''}.`);
      setState('saved');
      router.refresh();
    } catch (e) {
      setError(messageOf(e));
      setState('idle');
    }
  }

  return (
    <form className="space-y-8" onSubmit={(e) => { e.preventDefault(); void save(new FormData(e.currentTarget)); }} onChange={() => { if (state === 'saved') setState('idle'); }}>
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="block font-semibold">Name<input className="field mt-1.5 font-normal" name="name" required maxLength={80} autoComplete="given-name" defaultValue={profile?.name} /></label>
        <label className="block font-semibold">City
          <select className="field mt-1.5 font-normal" name="city" required defaultValue={profile?.city ?? ''}>
            <option value="" disabled>Choose your city</option>
            {cities.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="block font-semibold sm:col-span-2">Delivery address
          <input className="field mt-1.5 font-normal" name="address" required maxLength={200} autoComplete="street-address" defaultValue={profile?.address} placeholder="Flat, building, street" />
          <span className="mt-1.5 block text-sm font-normal text-muted">Only you can change this, here. No assistant can.</span>
        </label>
        <div className="sm:col-span-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button type="button" className="btn-plain" onClick={locate}>Use my location for delivery times</button>
            {hasSaved && <button type="button" className="min-h-10 text-muted underline underline-offset-4" onClick={() => { setLocation(null); setLocationNote('Your saved location will be removed when you save. We will use the city centre.'); }}>Use the city centre instead</button>}
          </div>
          <p className="mt-2 text-sm text-muted" aria-live="polite">{locationNote ?? (hasSaved ? 'Delivery times use your saved location.' : 'Without it, delivery times are measured from the city centre.')}</p>
        </div>
      </div>
      <fieldset>
        <legend className="font-semibold">Diet</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {Object.entries(DIET_LABEL).map(([value, label]) => (
            <label key={value} className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-card px-4 py-2 has-checked:border-beet has-checked:bg-beet-soft">
              <input type="radio" name="diet" value={value} required defaultChecked={profile?.diet === value} className="size-4 accent-beet" />
              <span><span className="block font-semibold">{label}</span><span className="block text-sm text-muted">{DIET_HINT[value]}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="font-semibold">Allergens to keep out of every order</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {Object.entries(ALLERGEN_LABEL).map(([value, label]) => (
            <label key={value} className="flex min-h-11 items-center gap-2 rounded-full border border-line bg-card px-4 has-checked:border-beet has-checked:bg-beet-soft">
              <input type="checkbox" name="allergens" value={value} defaultChecked={profile?.allergens.some((a) => a === value)} className="size-4 accent-beet" />{label}
            </label>
          ))}
        </div>
        <p className="mt-2 text-sm text-muted">These are all the allergens our restaurants label. We cannot check for others, such as fish, sesame or mustard.</p>
      </fieldset>
      <label className="block max-w-56 font-semibold">Usual budget per order (₹)
        <input className="field mt-1.5 font-normal" name="budget" type="number" inputMode="numeric" min={1} max={100000} required defaultValue={profile?.default_budget ?? 500} />
        <span className="mt-1.5 block text-sm font-normal text-muted">We warn you above this. It never blocks an order.</span>
      </label>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex items-center gap-4">
        <button className="btn-main" disabled={state === 'busy'}>{state === 'busy' ? 'Saving…' : next ? 'Save and start' : 'Save changes'}</button>
        <span role="status" className="font-semibold text-veg">{state === 'saved' ? 'Saved' : ''}</span>
      </div>
    </form>
  );
}
