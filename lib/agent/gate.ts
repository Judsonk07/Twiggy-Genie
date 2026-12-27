/**
 * The turn gate decides in code, not in the prompt, whether Genie may call place_order.
 * A message counts as approval only when it is a clear yes and nothing else.
 */

const YES = [
  // English
  'yes', 'yep', 'yeah', 'yup', 'ya', 'y', 'sure', 'ok', 'okay', 'okey', 'k', 'confirm', 'confirmed', 'i confirm', 'i approve', 'approved', 'go ahead', 'go for it', 'proceed',
  'place it', 'place order', 'place the order', 'place my order', 'order it', 'order this', 'order now', 'do it', 'book it', 'absolutely', 'definitely', 'of course', 'correct', 'yes i am sure', 'i am sure', 'im sure',
  // Hinglish
  'haan', 'haa', 'ha', 'han', 'haanji', 'hanji', 'ji', 'ji haan', 'theek hai', 'thik hai', 'theek h', 'thik h', 'kar do', 'kardo', 'kar dijiye', 'kar dena', 'order kar do', 'order kardo', 'order kar dijiye',
  'confirm karo', 'confirm kar do', 'confirm kardo', 'place kar do', 'place kardo', 'mangwa do', 'manga do', 'bilkul', 'sahi hai',
  // Hindi
  'हाँ', 'हां', 'जी', 'जी हाँ', 'जी हां', 'ठीक है', 'कर दो', 'कर दीजिए', 'ऑर्डर कर दो', 'ऑर्डर कर दीजिए', 'कन्फर्म', 'कन्फर्म करो', 'बिल्कुल', 'बिलकुल', 'मंगा दो', 'मंगवा दो',
].map((p) => p.normalize('NFC').split(' ')).sort((a, b) => b.length - a.length);

/** Words that change nothing around a yes. */
const POLITE = new Set(['please', 'pls', 'plz', 'thanks', 'thank', 'you', 'genie', 'yaar', 'bhai', 'and', 'so', 'then', 'now', 'just', 'कृपया', 'प्लीज', 'धन्यवाद']);
const MAX_WORDS = 10;

export function isAffirmative(message: string): boolean {
  const text = message.normalize('NFC').toLowerCase();
  if (/[?？]/.test(text)) return false;
  // Anything besides letters, spaces and light punctuation (digits, symbols, quotes) is more than a plain yes.
  if (/[^\p{L}\p{M}\s.,!'’।\-\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/u.test(text)) return false;
  const words = text.replace(/['’]/g, '').split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  if (words.length === 0 || words.length > MAX_WORDS) return false;
  if (words.length > 1 && words.every((w) => w === 'ha')) return false; // "ha ha" is laughter
  let saidYes = false;
  for (let i = 0; i < words.length;) {
    const phrase = YES.find((p) => p.every((w, j) => words[i + j] === w));
    if (phrase) {
      saidYes = true;
      i += phrase.length;
    } else if (POLITE.has(words[i]!)) i += 1;
    else return false;
  }
  return saidYes;
}

export type GateState = { turn: number; pendingPreviewId: string | null; previewShownTurn: number | null; highValueAskedTurn: number | null };

export type Gate = {
  /** The only confirmation id place_order may use in this turn, or null when it may not be called at all. */
  confirmationId: string | null;
  /** True only when Genie asked again about a large order in an earlier turn. */
  confirmHighValue: boolean;
};

export function openGate(state: GateState, message: string, previewIsCurrent: boolean): Gate {
  const earlier = (turn: number | null) => turn !== null && turn < state.turn;
  const allowed = previewIsCurrent && earlier(state.previewShownTurn) && isAffirmative(message);
  return {
    confirmationId: allowed ? state.pendingPreviewId : null,
    confirmHighValue: allowed && earlier(state.highValueAskedTurn),
  };
}
