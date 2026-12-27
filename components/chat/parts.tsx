'use client';

import { Fragment, useSyncExternalStore } from 'react';
import type { PreviewResult } from '@/lib/domain/order';
import type { ChatMessage } from '@/lib/agent/store';
import { Alert, Check, Chevron, VegMark } from '@/components/ui/icons';
import { rs } from '@/components/ui/labels';
import { WarnNote } from '@/components/ui/notes';
import { describe, errorOf, isTool, resultForDisplay } from './tools';

const bold = (text: string) => text.split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <strong key={i}>{s}</strong> : <Fragment key={i}>{s}</Fragment>));

/** Renders the little formatting models use (bold and lists) as elements. Never as HTML. */
export function RichText({ text }: { text: string }) {
  const blocks: { list: boolean; lines: string[] }[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) { blocks.push({ list: false, lines: [] }); continue; }
    const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    const last = blocks.at(-1);
    if (last && last.lines.length && last.list === Boolean(item)) last.lines.push(item?.[1] ?? line);
    else blocks.push({ list: Boolean(item), lines: [item?.[1] ?? line] });
  }
  return (
    <div className="space-y-2.5">
      {blocks.filter((b) => b.lines.length).map((b, i) => (b.list
        ? <ul key={i} className="list-disc space-y-1 pl-5 marker:text-beet">{b.lines.map((l, j) => <li key={j}>{bold(l)}</li>)}</ul>
        : <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{bold(l.replace(/^#+\s*/, ''))}</Fragment>)}</p>))}
    </div>
  );
}

type ToolPart = Extract<ChatMessage['parts'][number], { type: 'dynamic-tool' }>;

export function ToolLine({ part }: { part: ToolPart }) {
  const running = part.state === 'input-streaming' || part.state === 'input-available';
  const failed = errorOf(part);
  return (
    <details className="group text-sm text-muted">
      <summary className="flex min-h-8 list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
        {running ? <span className="thinking size-4 text-center leading-4"><span>•</span></span> : failed ? <Alert className="size-4 shrink-0 text-warn" /> : <Check className="size-4 shrink-0 text-veg" />}
        <span className="min-w-0 break-words">{describe(part)}</span>
        <Chevron className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
      </summary>
      <div className="mb-2 ml-6 mt-1 space-y-2">
        {([['Sent', part.input ?? {}], ['Received', running ? 'Waiting…' : resultForDisplay(part)]] as const).map(([label, value]) => (
          <div key={label}><p className="font-semibold">{label}</p><pre tabIndex={0} className="max-h-56 overflow-auto rounded-lg bg-sunk p-2.5 text-xs leading-relaxed text-ink">{JSON.stringify(value, null, 2)}</pre></div>
        ))}
      </div>
    </details>
  );
}
export { isTool };

const everySecond = (notify: () => void) => { const t = setInterval(notify, 1000); return () => clearInterval(t); };
const useSeconds = () => useSyncExternalStore(everySecond, () => Math.floor(Date.now() / 1000), () => null);

export function PreviewCard({ preview, active, askAgain, onConfirm }: { preview: PreviewResult; active: boolean; askAgain: boolean; onConfirm: () => void }) {
  const now = useSeconds();
  const left = now === null ? null : Math.max(0, Math.floor(Date.parse(preview.expires_at) / 1000) - now);
  const live = active && left !== 0;
  return (
    <section aria-label="Order preview" className={`card overflow-hidden ${live ? 'border-beet' : 'opacity-75'}`}>
      <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
        <h3>{preview.restaurant.name}</h3>
        <span className="shrink-0 text-sm tabular-nums text-muted">{!active ? 'Past preview' : left === null ? '' : left === 0 ? 'Expired' : `Valid for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}</span>
      </div>
      <ul className="space-y-2 px-4 py-3">
        {preview.items.map((i) => <li key={i.dish_id} className="flex items-start gap-2.5"><VegMark type={i.veg_type} className="mt-1 size-4" /><span className="flex-1">{i.quantity} × {i.name}</span><span className="tabular-nums">{rs(i.line_total)}</span></li>)}
      </ul>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-line px-4 py-3 text-sm">
        <dt className="text-muted">Deliver to</dt><dd className="text-right">{preview.delivery_address}</dd>
        <dt className="text-muted">Arrives in</dt><dd className="text-right">about {preview.eta_minutes} min</dd>
        <dt className="pt-1 text-base font-semibold">Total</dt><dd className="pt-1 text-right text-base font-semibold tabular-nums">{rs(preview.total)}</dd>
      </dl>
      {(preview.warnings.length > 0 || live) && (
        <div className="space-y-2 px-4 pb-4">
          {preview.warnings.map((w) => <WarnNote key={w}>{w}</WarnNote>)}
          {live && <button className="btn-main w-full" onClick={onConfirm}>{askAgain ? `Yes, really order for ${rs(preview.total)}` : 'Yes, place order'}</button>}
          {active && left === 0 && <p className="text-sm text-muted">Ask Genie for a fresh preview to order this.</p>}
        </div>
      )}
    </section>
  );
}
