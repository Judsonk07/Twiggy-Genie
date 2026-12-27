'use client';

import { useEffect, useState } from 'react';
import { STAGES } from '@/lib/domain/lifecycle';
import type { TrackedOrder } from '@/lib/domain/order';
import { api, messageOf } from './ui/api';
import { Check } from './ui/icons';
import { rs, STATUS_LABEL } from './ui/labels';
import { ErrorNote } from './ui/notes';

/** Live status over SSE. The server ends each stream before its time limit and EventSource reconnects by itself. */
export function OrderTracker({ orderId, initial }: { orderId: string; initial?: TrackedOrder }) {
  const [order, setOrder] = useState<TrackedOrder | null>(initial ?? null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const source = new EventSource(`/api/orders/${orderId}/events`);
    source.addEventListener('status', (e) => { setOrder(JSON.parse(e.data) as TrackedOrder); setOffline(false); });
    source.addEventListener('done', () => source.close());
    source.addEventListener('error', () => { if (source.readyState === EventSource.CLOSED) setOffline(true); });
    return () => source.close();
  }, [orderId]);

  async function cancel() {
    setCancelling(true);
    setError(null);
    try {
      await api(`/api/orders/${orderId}/cancel`, 'POST');
      setOrder(await api<TrackedOrder>(`/api/orders/${orderId}`));
    } catch (e) {
      setError(messageOf(e));
    }
    setCancelling(false);
  }

  if (!order) return <div className="card p-5 text-muted" role="status">{offline ? 'Could not load this order. Open the Orders page to see it.' : 'Loading your order…'}</div>;
  const cancelled = order.status === 'CANCELLED';
  const reached = STAGES.findIndex((s) => s === order.status);
  return (
    <section className="card p-4 sm:p-5" aria-label={`Order from ${order.restaurant.name}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg">{order.restaurant.name}</h2><span className="font-semibold tabular-nums">{rs(order.total)}</span>
      </div>
      <p className="mt-0.5 text-sm text-muted">{order.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
      <p className="mt-3 font-semibold" role="status">{STATUS_LABEL[order.status]}{order.minutes_remaining > 0 && <span className="font-normal text-muted"> · about {order.minutes_remaining} min left</span>}</p>
      {!cancelled && (
        <ol className="mt-3 grid grid-cols-5 gap-1.5">
          {STAGES.map((stage, i) => {
            const done = i <= reached;
            return (
              <li key={stage} className="text-xs" aria-current={i === reached ? 'step' : undefined}>
                <span className={`mb-1.5 flex h-6 items-center justify-center rounded-md ${done ? 'bg-beet text-white' : 'bg-sunk text-muted'}`}>{done && <Check className="size-3.5" />}</span>
                <span className={`block hyphens-auto ${done ? '' : 'text-muted'}`}>{{ PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Cooking', OUT_FOR_DELIVERY: 'On the way', DELIVERED: 'Delivered' }[stage]}</span>
              </li>
            );
          })}
        </ol>
      )}
      {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
      {order.can_cancel && <button className="btn-plain mt-4 !min-h-10 text-sm" disabled={cancelling} onClick={() => void cancel()}>{cancelling ? 'Cancelling…' : 'Cancel order'}</button>}
    </section>
  );
}
