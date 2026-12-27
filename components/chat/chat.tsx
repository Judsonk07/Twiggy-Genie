'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, ConversationSummary } from '@/lib/agent/store';
import type { CartView } from '@/lib/domain/cart';
import type { Meal } from '@/lib/domain/suggestions';
import { OrderTracker } from '@/components/order-tracker';
import { api } from '@/components/ui/api';
import { Bag, Close, Mic, Send, Speaker, Stop } from '@/components/ui/icons';
import { rs } from '@/components/ui/labels';
import { ErrorNote } from '@/components/ui/notes';
import { CartPanel } from './cart-panel';
import { PreviewCard, RichText, ToolLine } from './parts';
import { errorOf, isTool, outputOf } from './tools';
import { speak, useVoice, type VoiceLang } from './voice';

type Props = {
  name: string; conversationId: string | null; initialMessages: ChatMessage[]; initialCart: CartView; suggestions: { meal: Meal; messages: string[] };
  recent: ConversationSummary[]; agentReady: boolean;
};

/** Only the new text and the conversation id leave the browser. */
const transport = new DefaultChatTransport<ChatMessage>({
  api: '/api/chat',
  prepareSendMessagesRequest: ({ messages, body }) => ({
    body: { ...body, message: messages.at(-1)?.parts.map((p) => (p.type === 'text' ? p.text : '')).join('') ?? '' },
  }),
});

const CART_POLL_MS = 5_000;
const GREETING: Record<Meal, string> = { breakfast: 'Good morning', lunch: 'Lunch time', snack: 'Time for a snack', dinner: 'Dinner time', 'late night': 'Up late' };

/** The server answers errors before streaming in our JSON shape; the SDK hands over the raw body. */
function readableError(error: Error): string {
  try {
    const body = JSON.parse(error.message) as { error?: { message?: string } };
    if (body.error?.message) return body.error.message;
  } catch { return error.message && !/fetch|network/i.test(error.message) ? error.message : 'Could not reach Genie. Check your connection and try again.'; }
  return 'Genie could not answer. Please try again.';
}

export function Chat({ name, conversationId, initialMessages, initialCart, suggestions, recent, agentReady }: Props) {
  const [cart, setCart] = useState(initialCart);
  const [draft, setDraft] = useState('');
  const [lastSent, setLastSent] = useState('');
  const [lang, setLang] = useState<VoiceLang>('en-IN');
  const [aloud, setAloud] = useState(false);
  const conversation = useRef(conversationId);
  const sheet = useRef<HTMLDialogElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  // Only the newest answer counts, so a slow read never puts an older cart back on the screen.
  const cartVersion = useRef(0);
  const cartReads = useRef(0);
  const changeCart = useCallback((next: CartView) => { cartVersion.current += 1; setCart(next); }, []);
  const refreshCart = useCallback(() => {
    const version = cartVersion.current += 1;
    cartReads.current += 1;
    api<CartView>('/api/cart').then((next) => { if (version === cartVersion.current) setCart(next); }, () => undefined).finally(() => { cartReads.current -= 1; });
  }, []);
  const { messages, sendMessage, setMessages, status, stop, error, clearError } = useChat<ChatMessage>({
    transport, messages: initialMessages,
    onFinish: ({ message, isAbort, isError }) => {
      const id = message.metadata?.conversation_id;
      if (id && conversation.current !== id) {
        conversation.current = id;
        window.history.replaceState(null, '', `/chat?c=${id}`);
      }
      refreshCart();
      if (aloud && !isAbort && !isError) speak(message.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' '));
    },
  });
  const busy = status === 'submitted' || status === 'streaming';

  const send = useCallback((text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setLastSent(message);
    setDraft('');
    void sendMessage({ text: message }, { body: { conversation_id: conversation.current } });
  }, [busy, sendMessage]);
  const voice = useVoice(send);

  // The panel follows every finished cart tool call while the answer is still streaming.
  const cartCalls = useMemo(() => messages.reduce((n, m) => n + m.parts.filter((p) => isTool(p) && (p.toolName === 'add_to_cart' || p.toolName === 'place_order') && p.state === 'output-available').length, 0), [messages]);
  useEffect(() => { if (cartCalls > 0) refreshCart(); }, [cartCalls, refreshCart]);
  // Friends and other assistants change the same cart, so an open page keeps asking for it. On a slow connection it waits for the last answer first.
  useEffect(() => {
    const look = () => { if (document.visibilityState === 'visible' && cartReads.current === 0) refreshCart(); };
    const timer = setInterval(look, CART_POLL_MS);
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => { clearInterval(timer); window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look); };
  }, [refreshCart]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [messages, status]);

  const parts = messages.flatMap((m) => m.parts).filter(isTool);
  const lastPreview = parts.findLast((p) => outputOf(p, 'preview_order'))?.toolCallId;
  const sincePreview = parts.slice(parts.findIndex((p) => p.toolCallId === lastPreview) + 1);
  const previewActive = !busy && !sincePreview.some((p) => outputOf(p, 'place_order') || p.toolName === 'add_to_cart');
  const askAgain = sincePreview.some((p) => errorOf(p)?.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED');

  function retry() {
    clearError();
    if (messages.at(-1)?.role === 'user') setMessages(messages.slice(0, -1));
    send(lastSent);
  }
  async function newChat() {
    if (busy) await stop(); // Its onFinish restores the old conversation id, so it has to run first.
    conversation.current = null;
    clearError();
    setMessages([]);
    window.history.replaceState(null, '', '/chat');
  }
  const checkout = () => { sheet.current?.close(); send('Please show me the order preview for my cart'); };
  const panel = <CartPanel cart={cart} onChange={changeCart} onCheckout={checkout} busy={busy} />;

  return (
    <div className="flex min-h-0 flex-1">
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full max-w-2xl flex-col px-4 py-6">
            {messages.length === 0 && (
              <div className="my-auto">
                <h1 className="text-4xl sm:text-5xl">{GREETING[suggestions.meal]}, {name}.</h1>
                <p className="mt-2 text-lg text-muted">What do you feel like eating?</p>
                <ul className="mt-6 flex flex-col items-start gap-2">
                  {suggestions.messages.map((s) => <li key={s}><button className="min-h-11 rounded-xl border border-line bg-card px-4 py-2 text-left hover:border-beet hover:bg-beet-soft disabled:opacity-55" disabled={!agentReady} onClick={() => send(s)}>{s}</button></li>)}
                </ul>
                {recent.length > 0 && <details className="mt-8"><summary className="font-semibold text-muted">Earlier chats</summary><ul className="mt-1">{recent.slice(0, 8).map((c) => <li key={c.id}><a className="block truncate py-2 underline decoration-line underline-offset-4 hover:decoration-beet" href={`/chat?c=${c.id}`}>{c.title}</a></li>)}</ul></details>}
              </div>
            )}
            {messages.length > 0 && <button onClick={() => void newChat()} className="mb-4 min-h-9 self-end text-sm font-semibold text-beet underline underline-offset-4">New chat</button>}
            <div className="space-y-5" role="log" aria-label="Conversation">
              {messages.map((m) => (m.role === 'user' ? (
                <div key={m.id} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-beet px-4 py-2.5 text-white">{m.parts.map((p) => (p.type === 'text' ? p.text : ''))}</div>
              ) : (
                <div key={m.id} className="space-y-2.5">
                  {m.parts.map((p, i) => {
                    if (p.type === 'text') return p.text.trim() ? <RichText key={i} text={p.text} /> : null;
                    if (!isTool(p)) return null;
                    const preview = outputOf(p, 'preview_order');
                    const placed = outputOf(p, 'place_order');
                    return (
                      <div key={p.toolCallId} className="space-y-2.5">
                        <ToolLine part={p} />
                        {preview && <PreviewCard preview={preview} active={previewActive && p.toolCallId === lastPreview} askAgain={askAgain} onConfirm={() => send('yes')} />}
                        {placed && <OrderTracker orderId={placed.order_id} />}
                      </div>
                    );
                  })}
                </div>
              )))}
              {busy && <p className="thinking text-2xl leading-none text-beet" role="status" aria-label="Genie is working"><span>•</span><span>•</span><span>•</span></p>}
              {error && <ErrorNote action={<button className="font-semibold underline underline-offset-4" onClick={retry}>Try again</button>}>{readableError(error)}</ErrorNote>}
            </div>
            <div ref={bottom} />
          </div>
        </div>

        <div className="border-t border-line bg-card px-3 pb-[max(.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-4">
          <div className="mx-auto max-w-2xl">
            {!agentReady && <div className="mb-2"><ErrorNote>Genie is not connected to a language model. Your cart, orders and connected assistants still work.</ErrorNote></div>}
            {(voice.problem ?? voice.listening) && <p className="mb-2 text-sm text-muted" role="status">{voice.problem ?? (voice.heard || 'Listening…')}</p>}
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
              <button type="button" onClick={() => sheet.current?.showModal()} className="btn-plain relative !px-3 lg:hidden" aria-label={`Open cart, ${cart.item_count} items, ${rs(cart.total)}`}>
                <Bag />{cart.item_count > 0 && <span className="absolute -right-1.5 -top-1.5 grid min-w-5 place-items-center rounded-full bg-beet px-1 text-xs text-white">{cart.item_count}</span>}
              </button>
              <label className="sr-only" htmlFor="message">Message to Genie</label>
              <textarea id="message" rows={1} maxLength={1000} value={draft} placeholder="Ask for food…" className="field max-h-32 flex-1 resize-none py-2.5 [field-sizing:content]"
                onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }} />
              {busy ? <button type="button" className="btn-plain !px-3" onClick={() => void stop()} aria-label="Stop Genie"><Stop /></button>
                : <>
                  {voice.supported && !draft && <button type="button" disabled={!agentReady} className={voice.listening ? 'btn-main !px-3' : 'btn-plain !px-3'} aria-pressed={voice.listening} aria-label={voice.listening ? 'Stop listening' : 'Speak'} onClick={() => voice.toggle(lang)}><Mic /></button>}
                  <button className="btn-main !px-3" disabled={!draft.trim() || !agentReady} aria-label="Send"><Send /></button>
                </>}
            </form>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              {voice.supported ? <label className="flex items-center gap-1.5">Voice in
                <select className="rounded-md bg-transparent py-1 font-semibold text-ink" value={lang} onChange={(e) => setLang(e.target.value === 'hi-IN' ? 'hi-IN' : 'en-IN')}><option value="en-IN">English</option><option value="hi-IN">Hindi</option></select>
              </label> : <span>Voice input is not available in this browser. Please type.</span>}
              <button type="button" aria-pressed={aloud} className="flex min-h-8 items-center gap-1.5 aria-pressed:font-semibold aria-pressed:text-beet" onClick={() => { if (aloud) window.speechSynthesis?.cancel(); setAloud(!aloud); }}><Speaker className="size-4" />{aloud ? 'Reading replies aloud' : 'Read replies aloud'}</button>
            </div>
          </div>
        </div>
      </main>
      <aside className="hidden w-80 shrink-0 flex-col border-l border-line bg-card lg:flex xl:w-96" aria-label="Cart">{panel}</aside>
      <dialog ref={sheet} aria-label="Cart" className="mb-0 mt-auto h-[80dvh] w-full max-w-none rounded-t-3xl bg-card text-ink backdrop:bg-ink/50 lg:hidden" onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div className="flex h-full flex-col"><button className="ml-auto mr-3 mt-3 grid size-11 place-items-center rounded-lg hover:bg-sunk" aria-label="Close cart" onClick={() => sheet.current?.close()}><Close /></button>{panel}</div>
      </dialog>
    </div>
  );
}
