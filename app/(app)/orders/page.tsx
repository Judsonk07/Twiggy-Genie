import type { Metadata } from 'next';
import Link from 'next/link';
import { OrderTracker } from '@/components/order-tracker';
import { rs, STATUS_LABEL } from '@/components/ui/labels';
import { isFinal } from '@/lib/domain/lifecycle';
import { listOrders, trackOrder } from '@/lib/domain/order';
import { requireProfile } from '@/lib/http/page';

export const metadata: Metadata = { title: 'Orders' };

const when = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

export default async function OrdersPage() {
  const { ctx, userId } = await requireProfile();
  const orders = await listOrders(ctx, userId, 50);
  const live = await Promise.all(orders.filter((o) => !isFinal(o.status)).map((o) => trackOrder(ctx, userId, { order_id: o.order_id })));
  const past = orders.filter((o) => isFinal(o.status));
  return (
    <main className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-4 py-8">
        <h1 className="mb-6 text-3xl">Orders</h1>
        {orders.length === 0 && <div className="card p-8 text-center"><p className="text-muted">You have not ordered anything yet.</p><Link href="/chat" className="btn-main mt-5">Ask Genie</Link></div>}
        <div className="space-y-4">
          {live.map((o) => <OrderTracker key={o.order_id} orderId={o.order_id} initial={o} />)}
          {past.map((o) => (
            <article key={o.order_id} className="card p-4 sm:p-5">
              <div className="flex items-baseline justify-between gap-3"><h2 className="text-lg">{o.restaurant.name}</h2><span className="font-semibold tabular-nums">{rs(o.total)}</span></div>
              <p className="mt-1">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
              <p className="mt-2 text-sm text-muted">{STATUS_LABEL[o.status]} · {when.format(new Date(o.placed_at))}</p>
            </article>
          ))}
        </div>
      </div>
    </main>
  );
}
