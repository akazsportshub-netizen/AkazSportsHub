/** Pure gear-shop rules: no database, so they are easy to test. Money is whole minor units. */

export const MAX_LINES = 20;
export const MAX_QUANTITY = 20;
/** How long stock is held for an order that has not been paid. */
export const PAYMENT_WINDOW_MINUTES = 15;

export type OrderStatus = 'PENDING_PAYMENT' | 'PAID' | 'READY' | 'COLLECTED' | 'CANCELLED' | 'EXPIRED';

export interface CartLine {
  product_id: string;
  quantity: number;
}

export type CartProblem = 'EMPTY' | 'TOO_MANY_LINES' | 'BAD_QUANTITY';

/** Same product twice is one line with the quantities added. Returns the merged lines or the problem. */
export function mergeCart(lines: readonly CartLine[]): { lines: CartLine[] } | { problem: CartProblem } {
  if (lines.length === 0) return { problem: 'EMPTY' };
  const merged = new Map<string, number>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) return { problem: 'BAD_QUANTITY' };
    merged.set(line.product_id, (merged.get(line.product_id) ?? 0) + line.quantity);
  }
  if (merged.size > MAX_LINES) return { problem: 'TOO_MANY_LINES' };
  for (const quantity of merged.values()) if (quantity > MAX_QUANTITY) return { problem: 'BAD_QUANTITY' };
  return { lines: [...merged].map(([product_id, quantity]) => ({ product_id, quantity })) };
}

export function orderTotal(items: readonly { unit_price_minor: number; quantity: number }[]): number {
  return items.reduce((sum, item) => sum + item.unit_price_minor * item.quantity, 0);
}

/** Six digits, leading zeros allowed. `randomInt` is injected so tests are repeatable. */
export function pickupCode(randomInt: (maxExclusive: number) => number): string {
  return String(randomInt(1_000_000)).padStart(6, '0');
}

const NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['PAID', 'CANCELLED', 'EXPIRED'],
  PAID: ['READY', 'COLLECTED', 'CANCELLED'],
  READY: ['COLLECTED', 'CANCELLED'],
  COLLECTED: [],
  CANCELLED: [],
  EXPIRED: [],
};

export function canMove(from: OrderStatus, to: OrderStatus): boolean {
  return NEXT[from].includes(to);
}

/** Orders in these states hold stock; leaving them for CANCELLED or EXPIRED gives it back. */
export function holdsStock(status: OrderStatus): boolean {
  return status === 'PENDING_PAYMENT' || status === 'PAID' || status === 'READY';
}
