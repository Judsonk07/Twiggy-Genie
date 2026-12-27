const EARTH_RADIUS_KM = 6371;
const ROAD_FACTOR = 1.3; // road distance over straight line
const CITY_SPEED_KMH = 25;

export type Point = { lat: number; lng: number };

export function haversineKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const travelMinutes = (km: number): number => Math.ceil(((km * ROAD_FACTOR) / CITY_SPEED_KMH) * 60);

/** Dishes are prepared in parallel, so an order takes as long as its slowest dish. */
export const etaMinutes = (prepMinutes: readonly number[], travel: number): number => Math.max(...prepMinutes) + travel;
