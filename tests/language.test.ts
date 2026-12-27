import { describe, expect, it } from 'vitest';
import { readConstraints } from '@/lib/domain/language';

describe('limits in plain words', () => {
  it.each<[string, number | null]>([
    ['under 300', 300], ['under 300.', 300], ['under 300, please', 300], ['max 500', 500], ['ok up to 500', 500], ['300 ke andar', 300], ['₹300 से कम में', 300], ['under Rs. 300', 300],
    ['under ₹1,500', 1500], ['ten dosas under ₹10,000', 10000], ['under ₹1,00,000', 100000], ['under ₹12,000 for 30 people', 12000], ['noodles under 300 rupees', 300], ['under ₹50 snacks', 50], ['under 80 snacks', 80], ['under 80 bucks', 80], ['under ₹299.00', 299], ['under Rs 250.50', 250], ['under 300,2 biryanis', 300], ['under 300,20 min', 300], ['under 300 - 30 min', 300],
    ['biryani within 30-40 minutes', null], ['within 45 to 60 mins', null], ['deliver within 100 km', null], ['up to 20 rotis', null], ['at most 12 idlis please', null], ['less than 400 calories', null], ['within 30 min', null],
  ])('%j → %j', (text, price) => expect(readConstraints(text).maxPrice).toBe(price));
  it('reads both limits, and the longer end of a time range', () => {
    expect(readConstraints('spicy under 300 within 30 minutes')).toMatchObject({ maxPrice: 300, maxEta: 30 });
    expect(readConstraints('within 30-40 minutes, max ₹250')).toMatchObject({ maxPrice: 250, maxEta: 40 });
    expect(readConstraints('noodles under 300 rupees').rest).toBe('noodles');
  });
});

describe('allergens in plain words', () => {
  it.each<[string, string[]]>([
    ['no milk', ['dairy']], ['without cheese', ['dairy']], ['no cashews', ['tree_nut']], ['no paneer', ['dairy']], ['peanut-free please', ['peanut']],
    ['mujhe moongphali se allergy hai', ['peanut']], ["I can't eat peanuts", ['peanut']], ['I can’t have milk or soy', ['dairy', 'soy']], ['i do not eat eggs', ['egg']], ['peanut nahi hona chahiye', ['peanut']],
    // Unclear wording is always a rule.
    ['no nuts, paneer tikka please', ['dairy', 'peanut', 'tree_nut']], ['no peanuts, chicken biryani please', ['peanut']], ['no eggs chicken biryani', ['egg']], ['no butter chicken, I am allergic to dairy', ['dairy']],
    ['No dairy, peanut allergy', ['dairy', 'peanut']], ['no egg and nut allergy please', ['peanut', 'tree_nut', 'egg']], ['no egg, no peanut, milk allergy', ['dairy', 'peanut', 'egg']], ["I don't have milk, peanut allergy", ['dairy', 'peanut']],
    ['no cheese pizza please', ['dairy']], ['no egg fried rice please', ['egg']], ['without butter naan', ['dairy']], ['no egg biryani, chicken biryani', ['egg']], ['no butter chicken biryani, I want dal', ['dairy']],
    ['peanut allergy nahi khaunga', ['peanut']], ["are there no nuts here? I can't have them", ['peanut', 'tree_nut']], ['egg nahi hai kya? mujhe allergy hai', ['egg']], ['isme peanut nahi hai?', ['peanut']], ['no peanut allergy', ['peanut']], ['isme paneer nahi hai kya', ['dairy']],
    ['I am not allergic to egg, milk and peanuts I am allergic to', ['dairy', 'peanut', 'egg']], ['I am not only allergic to peanuts', ['peanut']], ['are there no peanuts in it?', ['peanut']],
    // These cannot mean anything else.
    ['no butter chicken, I want chicken biryani', []], ['no curd rice, lemon rice instead', []], ['is there no paneer?', []], ['paneer nahi hai kya', []],
    ['I am not allergic to peanuts', []], ['not allergic to soy, but allergic to egg', ['egg']], ['I have no peanut allergy', []], ["I don't have a peanut allergy", []], ['peanut se allergy nahi hai', []], ['I want paneer', []],
  ])('%j → %j', (text, allergens) => expect(readConstraints(text).allergens).toEqual(allergens));
});
