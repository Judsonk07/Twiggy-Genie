export const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type Stage = (typeof STAGES)[number];
export type OrderStatus = Stage | 'CANCELLED';

/** Seconds after placing at which each stage after PLACED begins. */
export type StageOffsets = readonly [accepted: number, preparing: number, outForDelivery: number, delivered: number];
export const DEFAULT_OFFSETS: StageOffsets = [20, 60, 120, 180];

export function parseOffsets(value: string | undefined): StageOffsets {
  if (!value?.trim()) return DEFAULT_OFFSETS;
  const parts = value.split(',').map((x) => Number(x.trim()));
  const [a, b, c, d] = parts;
  if (parts.length !== 4 || a === undefined || b === undefined || c === undefined || d === undefined
    || parts.some((n) => !Number.isFinite(n) || n <= 0) || !(a < b && b < c && c < d)) {
    throw new Error('ORDER_STAGE_SECONDS must be four increasing positive numbers, for example 20,60,120,180.');
  }
  return [a, b, c, d];
}

/** A shorter life for confirmation ids, for test servers. Never longer than the default. */
export function parsePreviewSeconds(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new Error('PREVIEW_SECONDS must be a whole number from 1 to 600.');
  return seconds;
}

/** Every stage reached by `now`, in order, with the time it was scheduled for. No stage can be skipped. */
export function statusAt(placedAt: Date, now: Date, offsets: StageOffsets): { status: Stage; events: { status: Stage; at: Date }[] } {
  const events = STAGES
    .map((status, i) => ({ status, at: new Date(placedAt.getTime() + (i === 0 ? 0 : (offsets[i - 1] ?? 0)) * 1000) }))
    .filter((e, i) => i === 0 || e.at.getTime() <= now.getTime());
  return { status: events.at(-1)?.status ?? 'PLACED', events };
}

export const isFinal = (status: OrderStatus) => status === 'DELIVERED' || status === 'CANCELLED';
export const canCancel = (status: OrderStatus) => status === 'PLACED' || status === 'ACCEPTED';
