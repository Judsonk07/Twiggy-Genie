import { allergenWords, normaliseAllergen, tighten, type Allergen, type Diet } from './guardrails';

const W = allergenWords.map((w) => w.replace(/ /g, '[ -]?')).join('|');
const LIST = `(?:${W})(?:e?s)?(?:\\s*(?:,|and|or|&|aur|/)\\s*(?:any\\s+)?(?:${W})(?:e?s)?)*`;
const EXCLUSIONS = [
  new RegExp(`\\b(?:no|without|avoid|exclude|excluding|not any|bina|zero|skip(?: the)?)\\s+(?:any\\s+|the\\s+)?(${LIST})\\b`, 'gi'),
  new RegExp(`\\ballerg(?:ic|y|ies)\\s+(?:to|is|are|:)?\\s*(?:all\\s+)?(${LIST})\\b`, 'gi'),
  new RegExp(`\\b(${LIST})[ -]+(?:free|allerg(?:y|ies|ic))\\b`, 'gi'),
  new RegExp(`\\b(${LIST})\\s+(?:nahi|nahin|mat)\\b`, 'gi'),
];
const ONE_WORD = new RegExp(`(?:${W})`, 'gi');

const PRICE = /(?:\b(?:under|below|less than|within|max(?:imum)?|up ?to|not more than|at most)\s*(?:of\s*)?(?:₹|rs\.?|inr)?\s*(\d{2,6})(?!\s*(?:min|m\b|minute|hour|km))|(?:₹|rs\.?\s*)?\b(\d{2,6})\s*(?:rupees|rs|₹)?\s*(?:ke|se)\s*(?:andar|under|kam|neeche))/i;
const MINUTES = /\b(?:in|within|under|less than|arrives? in)\s*(\d{1,3})\s*(?:-\s*)?(?:min(?:ute)?s?)\b/i;

export type StatedConstraints = { allergens: Allergen[]; diet: Diet | null; maxPrice: number | null; maxEta: number | null; rest: string };

/**
 * Reads constraints that were said in plain words, such as "no peanuts" or "under 300".
 * It can only add constraints, so a wrong reading makes results stricter, never unsafe.
 */
export function readConstraints(text: string): StatedConstraints {
  let rest = text;
  const allergens = new Set<Allergen>();
  for (const pattern of EXCLUSIONS) {
    rest = rest.replace(pattern, (_match, list: string) => {
      for (const word of list.match(ONE_WORD) ?? []) normaliseAllergen(word).forEach((a) => allergens.add(a));
      return ' ';
    });
  }
  let diet: Diet | null = null;
  const take = (pattern: RegExp, value: Diet) => {
    if (!pattern.test(rest)) return;
    rest = rest.replace(pattern, ' ');
    diet = diet ? tighten({ diet, allergens: [] }, { diet: value }).diet : value;
  };
  // Removed first so that "non-veg" is not read as "veg". It is a wider diet, so it adds no constraint.
  rest = rest.replace(/\bnon[ -]?veg(?:etarian)?\b/gi, ' ');
  take(/\bjain\b/gi, 'jain');
  take(/\b(?:pure[ -]?)?veg(?:etarian)?\b/gi, 'veg');
  take(/\beggetarian\b/gi, 'eggetarian');

  const eta = MINUTES.exec(rest);
  if (eta) rest = rest.replace(eta[0], ' ');
  const price = PRICE.exec(rest);
  if (price) rest = rest.replace(price[0], ' ');
  return {
    allergens: tighten({ diet: 'nonveg', allergens: [...allergens] }, {}).allergens,
    diet,
    maxPrice: price ? Number(price[1] ?? price[2]) : null,
    maxEta: eta ? Number(eta[1]) : null,
    rest: rest.replace(/\s+/g, ' ').trim(),
  };
}
