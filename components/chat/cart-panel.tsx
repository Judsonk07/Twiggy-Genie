'use client';

import { useState } from 'react';
import type { CartView } from '@/lib/domain/cart';
import { api, messageOf } from '@/components/ui/api';
import { Bag, Minus, Plus, VegMark } from '@/components/ui/icons';
import { ALLERGEN_LABEL, DIET_LABEL, rs } from '@/components/ui/labels';
import { ErrorNote, WarnNote } from '@/components/ui/notes';

export function CartPanel({ cart, onChange, onCheckout, busy }: { cart: CartView; onChange: (cart: CartView) => void; onCheckout: () => void; busy: boolean }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  async function run(work: () => Promise<void>) {
    setSaving(true);
    setError(null);
    try { await work(); } catch (e) { setError(messageOf(e)); }
    setSaving(false);
  }
  // The quantity on the screen may be old when friends add dishes too, so the server counts from the current one.
  const addOne = (dish_id: string) => run(async () => onChange(await api<CartView>('/api/cart/items', 'POST', { dish_id, quantity: 1, mode: 'add' })));
  const removeOne = (dish_id: string) => run(async () => onChange(await api<CartView>(`/api/cart/items?dish_id=${encodeURIComponent(dish_id)}`, 'DELETE')));
  const share = () => run(async () => {
    const { url } = await api<{ url: string }>('/api/group', 'POST');
    setLink(url);
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <h2 className="text-xl">Your cart</h2>
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Rules for this cart">
          <li className="chip">{DIET_LABEL[cart.constraints.diet]}</li>
          {cart.constraints.exclude_allergens.map((a) => <li key={a} className="chip">No {ALLERGEN_LABEL[a].toLowerCase()}</li>)}
        </ul>
        {cart.items.length === 0 ? (
          <div className="mt-10 text-center text-muted"><Bag className="mx-auto size-8" /><p className="mt-2">Nothing here yet. Tell Genie what you feel like.</p></div>
        ) : (
          <>
            <p className="mt-5 font-semibold">{cart.restaurant?.name}</p>
            <ul className="mt-1 divide-y divide-line">
              {cart.items.map((i) => (
                <li key={i.dish_id} className="py-3">
                  <div className="flex items-start gap-2.5"><VegMark type={i.veg_type} className="mt-1 size-4" /><span className="flex-1">{i.name}{i.added_by && <span className="block text-sm text-muted">Added by {i.added_by}</span>}</span><span className="tabular-nums">{rs(i.line_total)}</span></div>
                  <div className="mt-1.5 flex w-fit items-center rounded-lg border border-line" role="group" aria-label={`Quantity of ${i.name}`}>
                    <button className="grid size-10 place-items-center rounded-lg hover:bg-sunk disabled:opacity-40" disabled={saving || busy} aria-label={i.quantity === 1 ? `Remove ${i.name}` : `One less ${i.name}`} onClick={() => void removeOne(i.dish_id)}><Minus className="size-4" /></button>
                    <span className="w-7 text-center tabular-nums" aria-live="polite">{i.quantity}</span>
                    <button className="grid size-10 place-items-center rounded-lg hover:bg-sunk disabled:opacity-40" disabled={saving || busy || i.quantity >= 50} aria-label={`One more ${i.name}`} onClick={() => void addOne(i.dish_id)}><Plus className="size-4" /></button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-2 space-y-2">{cart.warnings.map((w) => <WarnNote key={w}>{w}</WarnNote>)}</div>
            <div className="mt-4 text-sm">
              {link ? (
                <div className="rounded-xl bg-sunk p-3"><p className="font-semibold">Friends can add with this link for 3 hours</p>
                  <input readOnly aria-label="Group order link" className="field mt-2 text-sm" value={link} onFocus={(e) => e.target.select()} />
                  <div className="mt-2 flex gap-2"><button className="btn-plain !min-h-10 !px-3" onClick={() => void run(async () => navigator.clipboard.writeText(link))}>Copy</button>
                    <button className="btn-plain !min-h-10 !px-3" onClick={() => void run(async () => { await api('/api/group', 'DELETE'); setLink(null); })}>Close link</button></div></div>
              ) : <button className="min-h-10 font-semibold text-beet underline underline-offset-4" disabled={saving} onClick={() => void share()}>Order with friends</button>}
              <button className="ml-4 min-h-10 text-muted underline underline-offset-4" disabled={saving || busy} onClick={() => void run(async () => { onChange(await api<CartView>('/api/cart', 'DELETE')); setLink(null); })}>Clear cart</button>
            </div>
          </>
        )}
        {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
      </div>
      {cart.items.length > 0 && (
        <div className="border-t border-line px-4 py-4">
          <div className="flex justify-between text-lg font-semibold"><span>Total</span><span className="tabular-nums">{rs(cart.total)}</span></div>
          <p className="text-sm text-muted">{cart.eta_minutes === null ? 'Cannot be delivered to you' : `About ${cart.eta_minutes} min`} · no extra fees</p>
          <button className="btn-main mt-3 w-full" disabled={busy || saving || !cart.deliverable} onClick={onCheckout}>Review order</button>
        </div>
      )}
    </div>
  );
}
