import { describe, expect, it } from 'vitest';
import {
  ALLERGENS, checkDish, DIETS, normaliseAllergen, normaliseAllergens, normaliseDiet, tighten, type Diet, type DishFacts, type VegType,
} from '@/lib/domain/guardrails';
import { readConstraints } from '@/lib/domain/language';
import { DomainError } from '@/lib/domain/errors';

const dish = (vegType: VegType, jainFriendly = false, allergens: DishFacts['allergens'] = []): DishFacts => ({ vegType, jainFriendly, allergens });

describe('checkDish: diets', () => {
  const table: [Diet, VegType, boolean, boolean][] = [
    ['veg', 'veg', false, true], ['veg', 'egg', false, false], ['veg', 'nonveg', false, false],
    ['jain', 'veg', true, true], ['jain', 'veg', false, false], ['jain', 'egg', true, false], ['jain', 'nonveg', true, false],
    ['eggetarian', 'veg', false, true], ['eggetarian', 'egg', false, true], ['eggetarian', 'nonveg', false, false],
    ['nonveg', 'veg', false, true], ['nonveg', 'egg', false, true], ['nonveg', 'nonveg', false, true],
  ];
  it.each(table)('%s and a %s dish (jain friendly: %s) → %s', (diet, vegType, jain, allowed) => {
    const result = checkDish(dish(vegType, jain), { diet, allergens: [] });
    expect(result.allowed).toBe(allowed);
    expect(result.reasons.length > 0).toBe(!allowed);
  });
});

describe('checkDish: allergens', () => {
  it.each(ALLERGENS)('%s blocks only dishes that contain it', (allergen) => {
    for (const other of ALLERGENS) {
      expect(checkDish(dish('veg', true, [other]), { diet: 'nonveg', allergens: [allergen] }).allowed).toBe(other !== allergen);
    }
  });
  it('reports every reason', () => {
    const { reasons } = checkDish(dish('nonveg', false, ['egg', 'gluten']), { diet: 'veg', allergens: ['egg', 'gluten'] });
    expect(reasons.map((r) => r.code)).toEqual(['ALLERGEN_BLOCKED', 'ALLERGEN_BLOCKED', 'DIET_BLOCKED']);
  });
});

describe('tighten', () => {
  it('never loosens the diet, whatever is asked', () => {
    for (const base of DIETS) for (const extra of DIETS) {
      expect(DIETS.indexOf(tighten({ diet: base, allergens: [] }, { diet: extra }).diet)).toBe(Math.min(DIETS.indexOf(base), DIETS.indexOf(extra)));
    }
  });
  it('a nonveg profile can be vegetarian today; a veg profile cannot be nonveg today', () => {
    expect(tighten({ diet: 'nonveg', allergens: [] }, { diet: 'veg' }).diet).toBe('veg');
    expect(tighten({ diet: 'veg', allergens: [] }, { diet: 'nonveg' }).diet).toBe('veg');
  });
  it('unions allergens', () => {
    expect(tighten({ diet: 'veg', allergens: ['peanut'] }, { allergens: ['dairy', 'peanut'] }).allergens).toEqual(['dairy', 'peanut']);
    expect(tighten({ diet: 'veg', allergens: ['peanut'] }, { allergens: [] }).allergens).toEqual(['peanut']);
  });
});

describe('normaliseAllergen', () => {
  it.each([
    ['peanuts', ['peanut']], ['Groundnut', ['peanut']], ['moongphali', ['peanut']], ['almonds', ['tree_nut']], ['cashew', ['tree_nut']], ['kaju', ['tree_nut']],
    ['badam', ['tree_nut']], ['walnuts', ['tree_nut']], ['pistachio', ['tree_nut']], ['tree_nut', ['tree_nut']], ['tree nuts', ['tree_nut']], ['tree-nut', ['tree_nut']],
    ['nuts', ['peanut', 'tree_nut']], ['milk', ['dairy']], ['lactose', ['dairy']], ['paneer', ['dairy']], ['cheese', ['dairy']], ['ghee', ['dairy']], ['curd', ['dairy']],
    ['wheat', ['gluten']], ['maida', ['gluten']], ['soya', ['soy']], ['prawns', ['shellfish']], ['shrimp', ['shellfish']], ['crab', ['shellfish']], ['lobster', ['shellfish']],
    ['eggs', ['egg']], ['anda', ['egg']], ['egg allergy', ['egg']], [' DAIRY ', ['dairy']], ['gluten-free', ['gluten']],
  ])('%s → %j', (word, tags) => expect(normaliseAllergen(word)).toEqual(tags));

  it.each(['fish', 'sesame', 'mustard', 'onion', 'xyz'])('%s is refused, not ignored', (word) => {
    expect(() => normaliseAllergen(word)).toThrow(DomainError);
    expect(() => normaliseAllergens(['peanut', word])).toThrow(/cannot check/);
  });
  it('treats empty words and "none" as no allergen', () => expect(normaliseAllergens(['', 'none', ' '])).toEqual([]));
});

describe('normaliseDiet', () => {
  it.each([['VEG', 'veg'], ['Vegetarian', 'veg'], ['non-veg', 'nonveg'], ['Non Vegetarian', 'nonveg'], ['Jain', 'jain'], ['eggetarian', 'eggetarian']])('%s → %s', (word, diet) => {
    expect(normaliseDiet(word)).toBe(diet);
  });
  it.each(['vegan', 'keto', '', 'constructor'])('rejects "%s"', (word) => expect(() => normaliseDiet(word)).toThrow(DomainError));
});

describe('readConstraints', () => {
  it.each([
    ['order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian', { allergens: ['peanut'], diet: 'veg', maxPrice: 300, maxEta: 30 }],
    ['jain food, gluten free', { allergens: ['gluten'], diet: 'jain', maxPrice: null, maxEta: null }],
    ['chinese food, I am allergic to soy', { allergens: ['soy'], diet: null, maxPrice: null, maxEta: null }],
    ['a vegetarian dinner without dairy under ₹350', { allergens: ['dairy'], diet: 'veg', maxPrice: 350, maxEta: null }],
    ['no nuts or eggs please', { allergens: ['peanut', 'tree_nut', 'egg'], diet: null, maxPrice: null, maxEta: null }],
    ['kuch spicy veg chahiye 300 ke andar', { allergens: [], diet: 'veg', maxPrice: 300, maxEta: null }],
    ['non-veg biryani for two', { allergens: [], diet: null, maxPrice: null, maxEta: null }],
    ['egg fried rice please', { allergens: [], diet: null, maxPrice: null, maxEta: null }],
    ['paneer biryani within 45 min', { allergens: [], diet: null, maxPrice: null, maxEta: 45 }],
  ])('%s', (text, expected) => {
    const { allergens, diet, maxPrice, maxEta } = readConstraints(text);
    expect({ allergens: [...allergens].sort(), diet, maxPrice, maxEta }).toEqual({ ...expected, allergens: [...expected.allergens].sort() });
  });
});
