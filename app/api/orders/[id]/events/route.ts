import { setTimeout as sleep } from 'node:timers/promises';
import { isFinal } from '@/lib/domain/lifecycle';
import { trackOrder } from '@/lib/domain/order';
import { userRoute } from '@/lib/http/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const STREAM_MS = 50_000; // Ends before maxDuration; EventSource then reconnects by itself.
const POLL_MS = 1_000;

export const GET = userRoute(async ({ req, ctx, userId, params }) => {
  const read = () => trackOrder(ctx, userId, { order_id: params.id });
  const first = await read(); // Someone else's order fails here with a normal 404.
  const encoder = new TextEncoder();
  const { signal } = req;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      const end = Date.now() + STREAM_MS;
      let order = first;
      let sent = '';
      try {
        send('retry: 1000\n\n');
        while (!signal.aborted) {
          const key = `${order.status}:${order.minutes_remaining}`;
          if (key !== sent) send(`event: status\ndata: ${JSON.stringify(order)}\n\n`);
          sent = key;
          if (isFinal(order.status)) {
            send('event: done\ndata: {}\n\n'); // Tells the browser not to reconnect.
            break;
          }
          if (Date.now() >= end) break;
          await sleep(POLL_MS, undefined, { signal });
          order = await read();
        }
        if (!signal.aborted) controller.close();
      } catch (error) {
        if (signal.aborted) return; // The browser left; there is nobody to tell.
        controller.error(error);
      }
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' } });
});
