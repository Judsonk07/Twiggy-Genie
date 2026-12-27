import type { Allergen, Diet } from '@/lib/domain/guardrails';
import type { OrderStatus } from '@/lib/domain/lifecycle';

export const DIET_LABEL: Record<Diet, string> = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
export const ALLERGEN_LABEL: Record<Allergen, string> = { dairy: 'Dairy', gluten: 'Gluten', soy: 'Soy', peanut: 'Peanuts', tree_nut: 'Tree nuts', egg: 'Egg', shellfish: 'Shellfish' };
export const STATUS_LABEL: Record<OrderStatus, string> = {
  PLACED: 'Order placed', ACCEPTED: 'Accepted by the restaurant', PREPARING: 'Being prepared', OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};
export const rs = (n: number) => `₹${n.toLocaleString('en-IN')}`;
