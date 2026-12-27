type Props = { className?: string };
const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
const icon = (paths: React.ReactNode) => function Icon({ className = 'size-5' }: Props) {
  return <svg {...base} className={className}>{paths}</svg>;
};
export const Send = icon(<path d="M12 19V5m-6 6 6-6 6 6" />);
export const Stop = icon(<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />);
export const Mic = icon(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>);
export const Speaker = icon(<><path d="M4 10v4h3l5 4V6L7 10H4Z" /><path d="M16 9a4 4 0 0 1 0 6m2.5-8.5a8 8 0 0 1 0 11" /></>);
export const Plus = icon(<path d="M12 6v12M6 12h12" />);
export const Minus = icon(<path d="M6 12h12" />);
export const Check = icon(<path d="m5 13 4.5 4.5L19 7.5" />);
export const Bag = icon(<><path d="M5 8h14l-1 12H6L5 8Z" /><path d="M9 8a3 3 0 0 1 6 0" /></>);
export const Chevron = icon(<path d="m9 6 6 6-6 6" />);
export const Close = icon(<path d="m6 6 12 12M18 6 6 18" />);
export const Alert = icon(<path d="M12 8v5m0 3.5v.01M12 3 2.5 20h19L12 3Z" />);

/** Twiggy's mark: a twig with two leaves. */
export function Logo({ className = '' }: Props) {
  return (
    <span className={`inline-flex items-center gap-1.5 font-display text-2xl font-bold tracking-tight ${className}`}>
      <svg viewBox="0 0 28 28" className="size-7 text-beet" aria-hidden="true">
        <path d="M6 25C9 17 13 11 21 4" stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none" />
        <path d="M11.500 15.500C5 15 3 11 3 7c5 0 9 2.500 8.500 8.500Z" fill="currentColor" />
        <path d="M15 12.500c5 2.500 9 .5 10.500-3.500-4.500-2-8.500-1-10.500 3.500Z" fill="currentColor" />
      </svg>
      twiggy
    </span>
  );
}

const MARKS = { veg: ['Vegetarian', 'text-veg'], egg: ['Contains egg', 'text-egg'], nonveg: ['Non-vegetarian', 'text-nonveg'] } as const;

/** The square mark used on food in India: a dot for veg and egg, a triangle for non-veg. */
export function VegMark({ type, className = 'size-4' }: { type: keyof typeof MARKS; className?: string }) {
  const [label, colour] = MARKS[type];
  return (
    <svg viewBox="0 0 16 16" role="img" aria-label={label} className={`${className} ${colour} shrink-0`}>
      <title>{label}</title>
      <rect x="1" y="1" width="14" height="14" rx="2" fill="#fff" stroke="currentColor" strokeWidth="1.800" />
      {type === 'nonveg' ? <path d="M8 4.200 12 11.500H4L8 4.200Z" fill="currentColor" /> : <circle cx="8" cy="8" r="3.500" fill="currentColor" />}
    </svg>
  );
}
