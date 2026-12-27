'use client';

import { useState } from 'react';
import type { GroupView } from '@/lib/domain/group';
import { api, messageOf } from './ui/api';
import { VegMark } from './ui/icons';
import { ALLERGEN_LABEL, rs } from './ui/labels';
import { ErrorNote } from './ui/notes';

export function GroupMenu({ token, initial }: { token: string; initial: GroupView }) {
  const [group, setGroup] = useState(initial);
  const [name, setName] = useState('');
  const [avoid, setAvoid] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState('');
  const dishes = group.dishes.filter((d) => !d.allergens.some((a) => avoid.includes(a)));

  async function add(id: string, dish: string) {
    if (!name.trim()) return setError('Enter your name first, so your friend knows who added it.');
    setBusy(id);
    setError(null);
    try {
      setGroup(await api<GroupView>(`/api/group/${token}/items`, 'POST', { name, dish_id: id, allergens: avoid }));
      setAdded(`Added ${dish}`);
    } catch (e) {
      setError(messageOf(e));
    }
    setBusy(null);
  }

  return (
    <>
      <h1 className="mt-8 text-3xl">Add to {group.host}’s order</h1>
      <p className="mt-1 text-muted">From {group.restaurant?.name}. Only {group.host} can place the order. Dishes that {group.host} cannot have are left out.</p>
      <label className="mt-6 block font-semibold">Your name<input className="field mt-1.5 font-normal" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} /></label>
      <fieldset className="mt-5"><legend className="font-semibold">Your allergens</legend>
        <div className="mt-2 flex flex-wrap gap-2">{Object.entries(ALLERGEN_LABEL).map(([value, label]) => (
          <label key={value} className="flex min-h-10 items-center gap-2 rounded-full border border-line bg-card px-3 text-sm has-checked:border-beet has-checked:bg-beet-soft">
            <input type="checkbox" className="accent-beet" checked={avoid.includes(value)} onChange={(e) => setAvoid(e.target.checked ? [...avoid, value] : avoid.filter((a) => a !== value))} />{label}
          </label>))}
        </div>
      </fieldset>
      <div className="sticky top-0 z-10 bg-page py-3" aria-live="polite">{error ? <ErrorNote>{error}</ErrorNote> : added && <p className="font-semibold text-veg">{added}</p>}</div>
      <ul className="card divide-y divide-line">
        {dishes.map((d) => (
          <li key={d.id} className="flex items-center gap-3 p-3.5"><VegMark type={d.veg_type} /><div className="min-w-0 flex-1"><p>{d.name}</p><p className="text-sm text-muted">{rs(d.price)} · spice {d.spice_level} of 5</p></div>
            <button className="btn-plain !min-h-10 !px-4 text-sm" disabled={busy !== null} aria-label={`Add ${d.name}, ${rs(d.price)}`} onClick={() => void add(d.id, d.name)}>{busy === d.id ? 'Adding…' : 'Add'}</button></li>))}
        {dishes.length === 0 && <li className="p-5 text-muted">No dish here fits everyone’s needs.</li>}
      </ul>
      <h2 className="mt-8 text-xl">In the order so far</h2>
      <ul className="mt-2 space-y-1">{group.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name}{i.added_by && <span className="text-muted"> · {i.added_by}</span>}</li>)}</ul>
    </>
  );
}
