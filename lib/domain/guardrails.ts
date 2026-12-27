import { DomainError, invalidInput } from './errors';

export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Strictest first. Each diet allows a subset of what the next one allows. */
export const DIETS = ['jain', 'veg', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export type VegType = 'veg' | 'egg' | 'nonveg';

export type Constraints = { diet: Diet; allergens: readonly Allergen[] };
export type DishFacts = { vegType: VegType; jainFriendly: boolean; allergens: readonly Allergen[] };
export type BlockReason = { code: 'ALLERGEN_BLOCKED'; allergen: Allergen; message: string } | { code: 'DIET_BLOCKED'; message: string };

export const allergenLabel = (a: Allergen) => (a === 'tree_nut' ? 'tree nuts' : a === 'peanut' ? 'peanuts' : a);
export const dietLabel: Record<Diet, string> = { jain: 'Jain', veg: 'vegetarian', eggetarian: 'eggetarian', nonveg: 'non-vegetarian' };

function dietProblem(dish: DishFacts, diet: Diet): string | null {
  switch (diet) {
    case 'nonveg': return null;
    case 'eggetarian': return dish.vegType === 'nonveg' ? 'It contains meat or fish, and the diet is eggetarian.' : null;
    case 'veg': return dish.vegType === 'veg' ? null : `It is ${dish.vegType === 'egg' ? 'made with egg' : 'non-vegetarian'}, and the diet is vegetarian.`;
    case 'jain':
      if (dish.vegType !== 'veg') return `It is ${dish.vegType === 'egg' ? 'made with egg' : 'non-vegetarian'}, and the diet is Jain.`;
      return dish.jainFriendly ? null : 'It is vegetarian but not Jain-friendly.';
  }
}

/** The only place that decides whether a dish is safe for someone (R1, R2). */
export function checkDish(dish: DishFacts, constraints: Constraints): { allowed: boolean; reasons: BlockReason[] } {
  const reasons: BlockReason[] = constraints.allergens
    .filter((a) => dish.allergens.includes(a))
    .map((allergen) => ({ code: 'ALLERGEN_BLOCKED', allergen, message: `It contains ${allergenLabel(allergen)}.` }));
  const diet = dietProblem(dish, constraints.diet);
  if (diet) reasons.push({ code: 'DIET_BLOCKED', message: diet });
  return { allowed: reasons.length === 0, reasons };
}

export const stricterDiet = (a: Diet, b: Diet | null | undefined): Diet =>
  b && DIETS.indexOf(b) < DIETS.indexOf(a) ? b : a;

/** Combines a base with extra constraints. The result is never looser than the base (R8). */
export function tighten(base: Constraints, extra: { diet?: Diet | null; allergens?: readonly Allergen[] }): { diet: Diet; allergens: Allergen[] } {
  const union = new Set([...base.allergens, ...(extra.allergens ?? [])]);
  return { diet: stricterDiet(base.diet, extra.diet), allergens: ALLERGENS.filter((a) => union.has(a)) };
}

const ALLERGEN_WORDS: Record<Allergen, string[]> = {
  peanut: ['peanut', 'groundnut', 'ground nut', 'moongphali', 'mungfali', 'moongfali', 'moong phali', 'chikki'],
  tree_nut: ['tree nut', 'treenut', 'almond', 'cashew', 'kaju', 'badam', 'walnut', 'akhrot', 'pistachio', 'pista', 'hazelnut', 'pecan', 'macadamia', 'dry fruit'],
  dairy: ['dairy', 'milk', 'lactose', 'paneer', 'cheese', 'ghee', 'curd', 'dahi', 'yogurt', 'yoghurt', 'butter', 'cream', 'malai', 'khoya', 'whey', 'casein', 'doodh'],
  gluten: ['gluten', 'wheat', 'maida', 'atta', 'suji', 'sooji', 'rava', 'semolina', 'barley', 'rye'],
  soy: ['soy', 'soya', 'soybean', 'soya bean', 'soy sauce', 'tofu', 'edamame'],
  shellfish: ['shellfish', 'shell fish', 'prawn', 'shrimp', 'crab', 'lobster', 'jhinga', 'crustacean'],
  egg: ['egg', 'anda', 'ande'],
};
const WORD_TO_ALLERGENS = new Map<string, Allergen[]>([
  ...ALLERGENS.flatMap((a) => ALLERGEN_WORDS[a].map((w): [string, Allergen[]] => [w, [a]])),
  ['nut', ['peanut', 'tree_nut']],
]);

/** Every word `normaliseAllergen` understands, longest first, for building matchers. */
export const allergenWords = [...WORD_TO_ALLERGENS.keys()].sort((a, b) => b.length - a.length);

const singular = (w: string) => (w.endsWith('sses') || w.endsWith('oes') ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w);

/** Maps a common word to our tags. Throws UNSUPPORTED_ALLERGEN for anything our data cannot verify. */
export function normaliseAllergen(word: string): Allergen[] {
  const cleaned = word.toLowerCase().replace(/[_-]+/g, ' ').replace(/\b(allerg(y|ies|ic)|free|products?|intoleran(t|ce))\b/g, ' ').replace(/\s+/g, ' ').trim();
  const found = WORD_TO_ALLERGENS.get(cleaned) ?? WORD_TO_ALLERGENS.get(singular(cleaned));
  if (found) return found;
  const shown = word.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 40) || 'That';
  throw new DomainError('UNSUPPORTED_ALLERGEN',
    `We cannot check dishes for "${shown}". Our restaurants only label: ${ALLERGENS.map(allergenLabel).join(', ')}.`,
    { details: { allergen: shown, supported: ALLERGENS }, nextStep: `Tell the user that Twiggy cannot verify "${shown}", so no dish can be promised to be free of it. Continue without it only if the user agrees.` });
}

const NOTHING = new Set(['', 'none', 'no', 'nil', 'null', 'n/a', 'na', 'nothing']);

export function normaliseAllergens(words: readonly string[] | null | undefined): Allergen[] {
  const found = new Set((words ?? []).filter((w) => !NOTHING.has(w.trim().toLowerCase())).flatMap(normaliseAllergen));
  return ALLERGENS.filter((a) => found.has(a));
}

const DIET_WORDS: Record<string, Diet> = {
  veg: 'veg', vegetarian: 'veg', pureveg: 'veg', shakahari: 'veg', jain: 'jain',
  eggetarian: 'eggetarian', eggitarian: 'eggetarian', egg: 'eggetarian', ovovegetarian: 'eggetarian',
  nonveg: 'nonveg', nonvegetarian: 'nonveg', omnivore: 'nonveg',
};

const dietKey = (word: string) => word.toLowerCase().replace(/[^a-z]/g, '');

/** The diet a word stands for, or null when it is not one of ours. */
export const readDiet = (word: string): Diet | null => (Object.hasOwn(DIET_WORDS, dietKey(word)) ? DIET_WORDS[dietKey(word)] ?? null : null);

export function normaliseDiet(word: string): Diet {
  const diet = readDiet(word);
  if (diet) return diet;
  const key = dietKey(word);
  throw invalidInput(
    key === 'vegan' ? 'Twiggy has no vegan diet. Use "veg" and exclude dairy.' : 'Diet must be one of: veg, jain, eggetarian, nonveg.',
    key === 'vegan' ? 'Call again with diet "veg" and exclude_allergens ["dairy"].' : undefined,
  );
}
