/** Names come from restaurant data, so they are bounded and carry no control or invisible formatting characters (R5). */
export const cleanName = (name: string): string =>
  name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/** Built only from structured fields. The dataset's own description is never used (R5). */
export const describeRestaurant = (r: { cuisine: string; city: string; rating: number }): string =>
  `${r.cuisine} restaurant in ${r.city}, rated ${r.rating.toFixed(1)}`;

export const rupees = (n: number): string => `₹${n.toLocaleString('en-IN')}`;

/** Lowercase words with simple plurals removed. */
export const words = (text: string): string[] =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean)
    .map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w));
