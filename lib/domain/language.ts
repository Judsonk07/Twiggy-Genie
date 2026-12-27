import { allergenWords, normaliseAllergen, tighten, type Allergen, type Diet } from './guardrails';

const W = allergenWords.map((w) => w.replace(/ /g, '[ -]?')).join('|');
const LIST = `(?:${W})(?:e?s)?(?:\\s*(?:,|and|or|&|aur|/)\\s*(?:any\\s+)?(?:${W})(?:e?s)?)*`;
const EXCLUSIONS = [
  new RegExp(`\\b(?:no|without|avoid|exclude|excluding|not any|bina|zero|skip(?: the)?)\\s+(?:any\\s+|the\\s+)?(${LIST})\\b`, 'gi'),
  new RegExp(`\\ballerg(?:ic|y|ies)\\s+(?:to|is|are|:)?\\s*(?:all\\s+)?(${LIST})\\b`, 'gi'),
  new RegExp(`\\b(${LIST})\\s+se\\s+(?:bhi\\s+)?allerg(?:y|ic)\\b`, 'gi'),
  new RegExp(`\\b(${LIST})[ -]+(?:free|allerg(?:y|ies|ic))\\b`, 'gi'),
  new RegExp(`\\b(?:can'?t|cannot|can not|don'?t|do not|never|must not|mustn'?t|should not|shouldn'?t)\\s+(?:eat|have|want|take|tolerate|digest|consume)\\s+(?:any\\s+|the\\s+)?(${LIST})\\b`, 'gi'),
  new RegExp(`\\b(${LIST})\\s+(?:nahi|nahin|mat)\\b`, 'gi'),
];
const ONE_WORD = new RegExp(`(?:${W})`, 'gi');

/** Dishes named after an allergen. "No butter chicken, I want biryani" turns down a dish; "no butter" states a rule. */
const DISH_NAME = /^no (?:butter chicken|paneer butter masala|paneer biryani|curd rice|egg fried rice|egg biryani|egg curry|prawn curry|crab masala|rava upma|peanut chikki)\s*[,.;!]/i;
const WANTS_OTHER = /\b(?:instead|i want|i'd like|give me|get me|chahiye)\b/i;
const SAFETY_TALK = /allerg|intoleran|can't|cannot|can not|avoid|\bisme\b|\bis mein\b|\bin (?:it|this|that)\b/i;

/**
 * The few readings that are clearly not a rule. Dropping a real allergy is far worse than keeping a false one, so each of these
 * needs a single allergen and an unmistakable sentence. Everything else stays a rule.
 */
function isNotAConstraint(before: string, match: string, after: string, list: string): boolean {
  if ((list.match(ONE_WORD) ?? []).length !== 1 || /[,&/]|\b(?:and|or|aur)\b/i.test(list)) return false;
  const ends = /^\s*(?:$|[.,;!])/;
  // "I am not allergic to peanuts"
  if (/^allerg/i.test(match)) return /\bnot\s+(?:actually\s+|really\s+)?$/i.test(before) && ends.test(after);
  // "I have no peanut allergy", "I don't have a peanut allergy", "peanut se allergy nahi hai"
  if (/allerg(?:y|ies|ic)$/i.test(match)) {
    return (/(?:\b(?:have|has|got) no|\b(?:do not|don't) have(?: an?| any)?)\s+$/i.test(before) && ends.test(after)) || /^\s+(?:nahi|nahin)(?:\s+(?:hai|h|he))?\s*(?:$|[.,;!])/i.test(after);
  }
  // A bare "no peanut allergy" may be short for "no peanuts, allergy", so it stays a rule.
  if ((/^(?:do not|don't) have\s/i.test(match) || (/^no\s/i.test(match) && /\b(?:have|has|got)\s+$/i.test(before))) && /^\s+allerg(?:y|ies)\s*(?:$|[.,;!])/i.test(after)) return true;
  if (SAFETY_TALK.test(before + match + after)) return false;
  // "no butter chicken, I want chicken biryani"
  if (DISH_NAME.test(match + after)) return WANTS_OTHER.test(after);
  // "is there no paneer?", "paneer nahi hai kya": paneer is also something to order, unlike nuts.
  return /^paneer$/i.test(list) && ((/\b(?:is|are) there\s+$/i.test(before) && /^\s*(?:today|available|left)?\s*\?/i.test(after))
    || (/\s(?:nahi|nahin)$/i.test(match) && /^\s+(?:hai|milta|milega)\s*(?:kya\b|\?)/i.test(after)));
}

/** 300, 1,500, 1,00,000 or 299.50. The part after the point is dropped, which is the stricter reading. */
const AMOUNT = '(\\d{1,3}(?:,\\d{2})*,\\d{3}|\\d{2,6})(?:\\.\\d{1,2})?(?!\\d|\\.\\d|,\\d{3})';
const CURRENCY = '(?:₹|rs\\b\\.?|inr\\b|rupees?\\b|rupaye\\b)';
const PRICE = new RegExp(`\\b(under|below|less than|within|max(?:imum)?|up ?to|not more than|at most)\\s*(?:of\\s*)?(${CURRENCY})?\\s*${AMOUNT}(\\s*(?:${CURRENCY}|/-))?`, 'gi');
const PRICE_AFTER = new RegExp(`(?:₹|\\brs\\.?)?\\s*(?<![\\d.,])${AMOUNT}\\s*(?:${CURRENCY}|रुपये|रुपए)?\\s*(?:ke|se|के|से)\\s*(?:andar|under|kam|neeche|अंदर|अन्दर|कम|नीचे)`, 'i');
/** After a number, these say that it is not money. */
const OTHER_UNIT = /^\s*-?\s*(?:min|minutes?|mins|m|hours?|hrs?|h|km|kms|kilomet\w*|k?cal|calories|%)\b/i;
/** "Up to 20 rotis" is a quantity. "Under 80 snacks" is money. */
const COUNTS = /^(?:up ?to|at most|max(?:imum)?|not more than|within)$/i;
const COUNTED = /^\s*(?:x\s*)?(?:plates?|pieces?|pcs|people|persons?|log|servings?|roti|naan|dosa|idli|vada|biryani|(?!rs\b|rupees\b|bucks\b|is\b|as\b|has\b|pls\b|plus\b|thanks\b)[a-z]{3,}s)\b/i;
const MINUTES = /\b(?:in|within|under|less than|arrives? in)\s*(\d{1,3})\s*(?:-\s*)?(?:min(?:ute)?s?)\b/i;
const MINUTE_RANGE = /\b(?:in|within|under|less than|up ?to|max|at most|arrives? in)\s*(\d{1,3})\s*(?:-|–|to)\s*(\d{1,3})\s*(?:min(?:ute)?s?)\b/i;

/** The longer end of "30-40 minutes". In "300 - 30 min" the first number is a price, so that is not a range. */
function readMinutes(text: string): { value: number; match: string } | null {
  const range = MINUTE_RANGE.exec(text);
  if (range && Number(range[1]) < Number(range[2])) return { value: Number(range[2]), match: range[0] };
  const single = MINUTES.exec(text);
  return single && { value: Number(single[1]), match: single[0] };
}

function readPrice(text: string): { value: number; match: string } | null {
  for (const m of text.matchAll(PRICE)) {
    const [match, word, before, amount, trailing] = m;
    const value = Number(amount!.replace(/,/g, ''));
    const after = text.slice(m.index + match.length);
    if (!before && !trailing && (OTHER_UNIT.test(after) || (value < 100 && COUNTS.test(word!) && COUNTED.test(after)))) continue;
    return { value, match };
  }
  const m = PRICE_AFTER.exec(text);
  return m ? { value: Number(m[1]!.replace(/,/g, '')), match: m[0] } : null;
}

export type StatedConstraints = { allergens: Allergen[]; diet: Diet | null; maxPrice: number | null; maxEta: number | null; rest: string };

/**
 * Reads constraints that were said in plain words, such as "no peanuts" or "under 300".
 * It can only add constraints. When the wording is unclear, it keeps the stricter reading.
 */
export function readConstraints(text: string): StatedConstraints {
  let rest = text.replace(/’/g, '\'');
  const allergens = new Set<Allergen>();
  for (const pattern of EXCLUSIONS) {
    rest = rest.replace(pattern, (match: string, list: string, at: number, whole: string) => {
      if (isNotAConstraint(whole.slice(0, at), match, whole.slice(at + match.length), list)) return match;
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
  rest = rest.replace(/\bnon[ -]?veg(?:etarians?)?\b/gi, ' ');
  take(/\bjain\b/gi, 'jain');
  take(/\b(?:pure[ -]?|strict(?:ly)?\s+)?(?:veg(?:etarians?)?|shakahari)\b/gi, 'veg');
  take(/\beggetarians?\b/gi, 'eggetarian');

  const eta = readMinutes(rest);
  if (eta) rest = rest.replace(eta.match, ' ');
  const price = readPrice(rest);
  if (price) rest = rest.replace(price.match, ' ');
  return {
    allergens: tighten({ diet: 'nonveg', allergens: [...allergens] }, {}).allergens,
    diet,
    maxPrice: price?.value ?? null,
    maxEta: eta?.value ?? null,
    rest: rest.replace(/\s+/g, ' ').trim(),
  };
}
