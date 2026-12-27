import { invalidInput } from './errors';
import { haversineKm, type Point } from './eta';

/** Mean of the restaurant coordinates in each city. */
export const CITY_CENTRES = {
  Bengaluru: { lat: 12.968, lng: 77.5871 },
  Mumbai: { lat: 19.059, lng: 72.8782 },
  Delhi: { lat: 28.6225, lng: 77.2146 },
  Hyderabad: { lat: 17.3892, lng: 78.4804 },
  Chennai: { lat: 13.0689, lng: 80.2747 },
  Pune: { lat: 18.5116, lng: 73.8745 },
} as const satisfies Record<string, Point>;
export type City = keyof typeof CITY_CENTRES;
export const CITIES = Object.keys(CITY_CENTRES) as City[];

const ALIASES: Record<string, City> = { bangalore: 'Bengaluru', newdelhi: 'Delhi', bombay: 'Mumbai', madras: 'Chennai' };

export function normaliseCity(input: string): City {
  const key = input.toLowerCase().replace(/[^a-z]/g, '');
  const city = CITIES.find((c) => c.toLowerCase() === key) ?? (Object.hasOwn(ALIASES, key) ? ALIASES[key] : undefined);
  if (!city) throw invalidInput(`Twiggy delivers in ${CITIES.join(', ')}.`);
  return city;
}

export const MAX_KM_FROM_CENTRE = 40;

/** Uses a device location only when it is plausibly in the chosen city. */
export function resolveLocation(city: City, device?: Point | null): Point & { source: 'device' | 'city_centre' } {
  if (device && haversineKm(device, CITY_CENTRES[city]) <= MAX_KM_FROM_CENTRE) return { lat: device.lat, lng: device.lng, source: 'device' };
  return { ...CITY_CENTRES[city], source: 'city_centre' };
}
