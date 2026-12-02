/** Pure rules for what a provider notification does to an order payment and its order. No database. */

export type OrderPaymentStatus = 'CREATED' | 'CAPTURED' | 'FAILED' | 'REFUND_PENDING' | 'REFUNDED';
export type OrderStatusName = 'PENDING_PAYMENT' | 'PAID' | 'READY' | 'COLLECTED' | 'CANCELLED' | 'EXPIRED';
export type EventKind = 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'VOIDED' | 'REFUNDED' | 'ACTION_FAILED';

export interface PaymentDecision {
  outcome: 'APPLIED' | 'STALE' | 'IGNORED';
  /** New payment status, or null to leave it. */
  payment: OrderPaymentStatus | null;
  /** The order becomes PAID. */
  orderPaid: boolean;
  /** Money was taken that the order cannot use: send it back. */
  refund: boolean;
  /** Flag the payment for a person to look at. */
  review: boolean;
  /** The money is back with the customer: the order no longer owes a refund. */
  refundDone: boolean;
}

const NONE: PaymentDecision = { outcome: 'IGNORED', payment: null, orderPaid: false, refund: false, review: false, refundDone: false };

export function decidePaymentEvent(
  kind: EventKind,
  payment: OrderPaymentStatus,
  order: OrderStatusName,
  amountMismatch: boolean,
): PaymentDecision {
  switch (kind) {
    // Orders are charged straight away, so a hold or its release means nothing here.
    case 'AUTHORIZED':
    case 'VOIDED':
      return NONE;
    case 'CAPTURED':
      if (payment !== 'CREATED' && payment !== 'FAILED') return { ...NONE, outcome: 'STALE' };
      // Never trust a notification whose amount differs from what we asked for: keep the money, flag it, do not fulfil the order.
      if (amountMismatch) return { ...NONE, outcome: 'APPLIED', payment: 'CAPTURED', review: true };
      if (order === 'PENDING_PAYMENT') return { ...NONE, outcome: 'APPLIED', payment: 'CAPTURED', orderPaid: true };
      // Paid after the order was cancelled or released, or a second payment for an order already paid.
      return { ...NONE, outcome: 'APPLIED', payment: 'CAPTURED', refund: true };
    case 'FAILED':
      return payment === 'CREATED' ? { ...NONE, outcome: 'APPLIED', payment: 'FAILED' } : { ...NONE, outcome: 'STALE' };
    case 'REFUNDED':
      return payment === 'CAPTURED' || payment === 'REFUND_PENDING'
        ? { ...NONE, outcome: 'APPLIED', payment: 'REFUNDED', refundDone: true }
        : { ...NONE, outcome: 'STALE' };
    case 'ACTION_FAILED':
      // A refund we asked for was rejected: put the payment back and stop automating it until someone has looked.
      return { ...NONE, outcome: 'APPLIED', payment: payment === 'REFUND_PENDING' ? 'CAPTURED' : null, review: true };
  }
}
