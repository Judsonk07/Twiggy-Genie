import { sql } from 'drizzle-orm';
import {
  boolean, check, doublePrecision, index, integer, json, pgTable, primaryKey, real, smallint, text, timestamp,
  unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import type { Allergen, Diet, VegType } from '@/lib/domain/guardrails';
import type { OrderStatus } from '@/lib/domain/lifecycle';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  isEval: boolean('is_eval').notNull().default(false),
  createdAt: createdAt(),
}, (t) => [check('users_email_lowercase', sql`${t.email} = lower(${t.email})`)]);

const userId = () => uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' });

export const profiles = pgTable('profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  city: text('city').notNull(),
  addressText: text('address_text').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  diet: text('diet').$type<Diet>().notNull(),
  allergens: text('allergens').array().$type<Allergen[]>().notNull().default(sql`'{}'::text[]`),
  defaultBudget: integer('default_budget').notNull().default(500),
}, (t) => [
  check('profiles_diet', sql`${t.diet} in ('veg','jain','eggetarian','nonveg')`),
  check('profiles_budget', sql`${t.defaultBudget} > 0`),
]);

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: userId(),
  expiresAt: ts('expires_at').notNull(),
}, (t) => [index('sessions_user').on(t.userId)]);

export const mcpTokens = pgTable('mcp_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: userId(),
  tokenHash: text('token_hash').notNull().unique(),
  label: text('label').notNull(),
  createdAt: createdAt(),
  lastUsedAt: ts('last_used_at'),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
}, (t) => [index('mcp_tokens_user').on(t.userId)]);

export const rateLimits = pgTable('rate_limits', {
  key: text('key').notNull(),
  windowStart: ts('window_start').notNull(),
  count: integer('count').notNull(),
}, (t) => [primaryKey({ columns: [t.key, t.windowStart] })]);

export const restaurants = pgTable('restaurants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  cuisine: text('cuisine').notNull(),
  // Untrusted. Never selected by the domain read functions (R5).
  descriptionRaw: text('description_raw').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  rating: real('rating').notNull(),
  openHours: text('open_hours').notNull(),
  isOpen: boolean('is_open').notNull(),
  priceBand: smallint('price_band').notNull(),
}, (t) => [
  index('restaurants_city_open').on(t.city, t.isOpen),
  check('restaurants_price_band', sql`${t.priceBand} between 1 and 4`),
]);

export const dishes = pgTable('dishes', {
  id: text('id').primaryKey(),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id),
  name: text('name').notNull(),
  vegType: text('veg_type').$type<VegType>().notNull(),
  jainFriendly: boolean('jain_friendly').notNull(),
  spiceLevel: smallint('spice_level').notNull(),
  allergens: text('allergens').array().$type<Allergen[]>().notNull(),
  price: integer('price').notNull(),
  prepMinutes: integer('prep_minutes').notNull(),
  rating: real('rating').notNull(),
}, (t) => [
  index('dishes_restaurant_price').on(t.restaurantId, t.price),
  check('dishes_veg_type', sql`${t.vegType} in ('veg','egg','nonveg')`),
  check('dishes_spice', sql`${t.spiceLevel} between 0 and 5`),
  check('dishes_price', sql`${t.price} > 0`),
]);

export const carts = pgTable('carts', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: userId(),
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  extraAllergens: text('extra_allergens').array().$type<Allergen[]>().notNull().default(sql`'{}'::text[]`),
  stricterDiet: text('stricter_diet').$type<Diet>(),
  status: text('status').$type<'active' | 'ordered'>().notNull().default('active'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('carts_one_active').on(t.userId).where(sql`${t.status} = 'active'`),
  check('carts_status', sql`${t.status} in ('active','ordered')`),
]);

export const cartItems = pgTable('cart_items', {
  cartId: uuid('cart_id').notNull().references(() => carts.id, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull().references(() => dishes.id),
  quantity: integer('quantity').notNull(),
  // Display name of a friend who added it through a group link. Untrusted text.
  addedBy: text('added_by'),
  addedAt: ts('added_at').notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.cartId, t.dishId] }),
  check('cart_items_quantity', sql`${t.quantity} between 1 and 50`),
]);

export type AddressSnapshot = { text: string; city: string; lat: number; lng: number };

export const orderPreviews = pgTable('order_previews', {
  id: text('id').primaryKey(),
  userId: userId(),
  cartId: uuid('cart_id').notNull().references(() => carts.id),
  cartHash: text('cart_hash').notNull(),
  total: integer('total').notNull(),
  address: json('address').$type<AddressSnapshot>().notNull(),
  etaMinutes: integer('eta_minutes').notNull(),
  createdAt: createdAt(),
  expiresAt: ts('expires_at').notNull(),
  highValueChallengedAt: ts('high_value_challenged_at'),
  consumedAt: ts('consumed_at'),
  supersededAt: ts('superseded_at'),
  orderId: uuid('order_id'),
}, (t) => [index('order_previews_user').on(t.userId, t.createdAt)]);

export const orders = pgTable('orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: userId(),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id),
  previewId: text('preview_id').notNull().unique().references(() => orderPreviews.id),
  total: integer('total').notNull(),
  address: json('address').$type<AddressSnapshot>().notNull(),
  etaMinutes: integer('eta_minutes').notNull(),
  status: text('status').$type<OrderStatus>().notNull(),
  placedAt: ts('placed_at').notNull(),
  cancelledAt: ts('cancelled_at'),
}, (t) => [
  index('orders_user_placed').on(t.userId, t.placedAt),
  check('orders_status', sql`${t.status} in ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')`),
]);

export const orderItems = pgTable('order_items', {
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull().references(() => dishes.id),
  name: text('name').notNull(),
  unitPrice: integer('unit_price').notNull(),
  quantity: integer('quantity').notNull(),
}, (t) => [primaryKey({ columns: [t.orderId, t.dishId] }), check('order_items_quantity', sql`${t.quantity} > 0`)]);

export const orderEvents = pgTable('order_events', {
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  status: text('status').$type<OrderStatus>().notNull(),
  at: ts('at').notNull(),
}, (t) => [unique('order_events_once').on(t.orderId, t.status)]);

export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: userId(),
  title: text('title').notNull().default(''),
  turn: integer('turn').notNull().default(0),
  // Turn gate (R3, R4)
  pendingPreviewId: text('pending_preview_id'),
  previewShownTurn: integer('preview_shown_turn'),
  highValueAskedTurn: integer('high_value_asked_turn'),
  // Constraints stated in this chat. They only ever tighten (R8).
  extraAllergens: text('extra_allergens').array().$type<Allergen[]>().notNull().default(sql`'{}'::text[]`),
  stricterDiet: text('stricter_diet').$type<Diet>(),
  maxTotal: integer('max_total'),
  // Set while a turn is running, so two requests cannot interleave.
  busyUntil: ts('busy_until'),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('conversations_user').on(t.userId, t.updatedAt)]);

export const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  userId: userId(),
  turn: integer('turn').notNull(),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  // json, not jsonb: key order is kept, which keeps provider prompt caches valid.
  parts: json('parts').notNull(),
  metadata: json('metadata'),
  createdAt: createdAt(),
}, (t) => [unique('messages_turn_role').on(t.conversationId, t.turn, t.role)]);

export const groupLinks = pgTable('group_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: userId(),
  cartId: uuid('cart_id').notNull().references(() => carts.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
}, (t) => [index('group_links_user').on(t.userId)]);
