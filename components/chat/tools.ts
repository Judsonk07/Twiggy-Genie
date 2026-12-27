import type { ErrorBody } from '@/lib/domain/errors';
import type { CartView } from '@/lib/domain/cart';
import type { PlacedOrder, PreviewResult } from '@/lib/domain/order';
import type { MenuResult, SearchResult } from '@/lib/domain/search';
import { ALLERGEN_LABEL, rs, STATUS_LABEL } from '@/components/ui/labels';
import type { ChatMessage } from '@/lib/agent/store';

type DynamicPart = Extract<ChatMessage['parts'][number], { type: 'dynamic-tool' }>;
type Outputs = { search_restaurants: SearchResult; get_menu: MenuResult; add_to_cart: CartView; view_cart: CartView; preview_order: PreviewResult; place_order: PlacedOrder; track_order: PlacedOrder; cancel_order: { order_id: string } };

export const isTool = (part: ChatMessage['parts'][number]): part is DynamicPart => part.type === 'dynamic-tool';

type Raw = { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] };

export function outputOf<N extends keyof Outputs>(part: DynamicPart, name: N): Outputs[N] | null {
  if (part.toolName !== name || part.state !== 'output-available') return null;
  const raw = part.output as Raw;
  return raw.isError ? null : (raw.structuredContent as Outputs[N] | undefined) ?? null;
}
export function errorOf(part: DynamicPart): ErrorBody['error'] | null {
  if (part.state === 'output-error') return { code: 'INTERNAL', message: 'This step failed.' };
  if (part.state !== 'output-available' || !(part.output as Raw).isError) return null;
  try {
    return (JSON.parse((part.output as Raw).content?.[0]?.text ?? '') as ErrorBody).error;
  } catch {
    return { code: 'INTERNAL', message: 'This step failed.' };
  }
}
export const resultForDisplay = (part: DynamicPart): unknown => (part.state === 'output-available' ? (part.output as Raw).structuredContent ?? errorOf(part) : errorOf(part));

function searchPhrase(a: Record<string, unknown>): string {
  const min = Number(a.min_spice ?? 0);
  const named = [typeof a.cuisine === 'string' ? a.cuisine : '', typeof a.query === 'string' && a.query ? `“${a.query}”` : ''].filter(Boolean);
  const words = [
    min >= 4 ? 'spicy' : typeof a.max_spice === 'number' && a.max_spice <= 2 ? 'mild' : '', a.veg_only || a.diet === 'veg' ? 'veg' : a.diet === 'jain' ? 'Jain' : '', ...(named.length ? named : ['dishes']),
  ].filter(Boolean);
  const without = Array.isArray(a.exclude_allergens) && a.exclude_allergens.length ? ` without ${a.exclude_allergens.map((x) => (ALLERGEN_LABEL as Record<string, string>)[String(x)]?.toLowerCase() ?? String(x)).join(', ')}` : '';
  return `${words.join(' ')}${typeof a.max_price === 'number' ? ` under ${rs(a.max_price)}` : ''}${typeof a.max_eta_minutes === 'number' ? ` in ${a.max_eta_minutes} min` : ''}${without}`;
}

/** One line in plain words for each tool call. */
export function describe(part: DynamicPart): string {
  const args = (part.input ?? {}) as Record<string, unknown>;
  const running = part.state === 'input-streaming' || part.state === 'input-available';
  const failed = errorOf(part);
  switch (part.toolName) {
    case 'search_restaurants': {
      const out = outputOf(part, 'search_restaurants');
      return running ? `Searching for ${searchPhrase(args)}…` : `Searched for ${searchPhrase(args)}${out ? ` · ${out.total_dishes === 0 ? 'nothing safe found' : `${out.total_dishes} ${out.total_dishes === 1 ? 'dish' : 'dishes'} found`}` : ''}`;
    }
    case 'get_menu': return running ? 'Reading the menu…' : `Read the menu of ${outputOf(part, 'get_menu')?.restaurant.name ?? 'a restaurant'}`;
    case 'add_to_cart': {
      if (running) return 'Updating your cart…';
      if (failed) return `Not added: ${failed.message}`;
      const out = outputOf(part, 'add_to_cart');
      const item = out?.items.find((i) => i.dish_id === String(args.dish_id).toUpperCase());
      return item ? `Cart now has ${item.quantity} × ${item.name}` : 'Removed a dish from your cart';
    }
    case 'view_cart': return running ? 'Checking your cart…' : 'Checked your cart';
    case 'preview_order': return running ? 'Preparing the preview…' : failed ? `No preview: ${failed.message}` : 'Prepared the preview';
    case 'place_order': return running ? 'Placing your order…' : failed ? (failed.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED' ? 'Large order: one more yes is needed' : `Not placed: ${failed.message}`) : 'Placed your order';
    case 'track_order': { const out = outputOf(part, 'track_order'); return running ? 'Checking your order…' : `Checked your order${out ? ` · ${STATUS_LABEL[out.status]}` : ''}`; }
    case 'cancel_order': return running ? 'Cancelling…' : failed ? `Not cancelled: ${failed.message}` : 'Cancelled your order';
    default: return part.toolName;
  }
}
