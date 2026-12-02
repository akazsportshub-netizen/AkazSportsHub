import {
  BadGatewayException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleInit,
} from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { apiError, errorMessage } from '../common/api-error';
import { CurrencyCode } from '../common/money';
import { PaymentProviderName } from '../config/app-config';
import { DatabaseService, Queryable } from '../database/database.service';
import { ProviderEvent, ProviderEventOutcome } from '../payments/payment-events';
import { PaymentGatewayRegistry } from '../payments/payment-gateway.registry';
import { PaymentsService } from '../payments/payments.service';
import { decidePaymentEvent, OrderPaymentStatus, OrderStatusName } from './order-payment';

const MAX_PAYMENTS_PER_ORDER = 5;

interface PaymentRow {
  id: string;
  order_id: string;
  provider: PaymentProviderName;
  status: OrderPaymentStatus;
  amount_minor: number;
  currency: CurrencyCode;
  provider_payment_id: string | null;
  provider_capture_id: string | null;
  provider_customer_id: string | null;
  needs_review: boolean;
}

export interface StartOrderPaymentResult {
  payment_id: string;
  provider: PaymentProviderName;
  checkout_url: string;
  amount_minor: number;
  currency: CurrencyCode;
}

/**
 * Card payment for gear-shop orders: an immediate charge, and a refund when a paid order is cancelled.
 *
 * Provider notifications reach this service through PaymentsService (they are the same webhooks as for
 * bookings); anything that matches no booking payment is offered here. As in the booking code, provider
 * calls never run inside a database transaction: a refund is claimed (CAPTURED → REFUND_PENDING) first,
 * then sent, then settled, so a crash leaves a visible REFUND_PENDING row rather than a lost or doubled refund.
 */
@Injectable()
export class OrderPaymentsService implements OnModuleInit {
  private readonly logger = new Logger(OrderPaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly payments: PaymentsService,
    private readonly gateways: PaymentGatewayRegistry,
  ) {}

  onModuleInit(): void {
    this.payments.registerFallback((q, event, after) => this.handleEvent(q, event, after));
  }

  // ---- starting a payment ----------------------------------------------------------

  async start(orderId: string, user: AuthUser): Promise<StartOrderPaymentResult> {
    const [order] = await this.db.query<{
      status: OrderStatusName; open: boolean; total_minor: number; currency: CurrencyCode; venue_name: string; country: string;
      full_name: string; email: string | null; phone_e164: string | null; attempts: number;
    }>(/* sql */ `
      SELECT o.status, (o.payment_expires_at > now()) AS open, o.total_minor, o.currency, v.name AS venue_name, v.country_code AS country,
             u.full_name, u.email, u.phone_e164,
             (SELECT count(*)::int FROM order_payments p WHERE p.order_id = o.id) AS attempts
        FROM orders o JOIN venues v ON v.id = o.venue_id JOIN users u ON u.id = o.user_id
       WHERE o.id = $1 AND o.user_id = $2`, [orderId, user.id]);
    if (!order) throw new NotFoundException(apiError('ORDER_NOT_FOUND', 'Order not found'));
    if (order.status !== 'PENDING_PAYMENT') throw new ConflictException(apiError('ORDER_NOT_PAYABLE', 'This order is not waiting for payment'));
    if (!order.open) throw new ConflictException(apiError('ORDER_EXPIRED', 'The payment window for this order has passed'));
    if (order.attempts >= MAX_PAYMENTS_PER_ORDER) {
      throw new HttpException(apiError('TOO_MANY_ATTEMPTS', 'Too many payment attempts for this order'), HttpStatus.TOO_MANY_REQUESTS);
    }

    const gateway = this.gateways.forNewPayments();
    const [created] = await this.db.query<{ id: string }>(/* sql */ `
      INSERT INTO order_payments (order_id, provider, amount_minor, currency) VALUES ($1,$2,$3,$4) RETURNING id`,
      [orderId, gateway.name, order.total_minor, order.currency]);
    try {
      const payment = await gateway.createPayment({
        attemptId: created.id,
        bookingId: orderId,   // the gateways only echo these two back as metadata
        shareId: orderId,
        flow: 'CHARGE',
        amountMinor: order.total_minor,
        currency: order.currency,
        countryCode: order.country,
        description: `${order.venue_name} — gear order`,
        payer: { fullName: order.full_name, email: order.email, phoneE164: order.phone_e164 },
      });
      await this.db.query(/* sql */ `UPDATE order_payments SET provider_payment_id = $2, checkout_url = $3 WHERE id = $1`,
        [created.id, payment.providerPaymentId, payment.checkoutUrl]);
      return { payment_id: created.id, provider: gateway.name, checkout_url: payment.checkoutUrl, amount_minor: order.total_minor, currency: order.currency };
    } catch (error) {
      await this.db.query(/* sql */ `UPDATE order_payments SET status = 'FAILED', failure_reason = $2 WHERE id = $1 AND status = 'CREATED'`,
        [created.id, errorMessage(error).slice(0, 500)]);
      this.logger.error(`Could not start payment for order ${orderId}: ${errorMessage(error)}`);
      throw new BadGatewayException(apiError('PAYMENT_PROVIDER_ERROR', 'The payment provider could not start the payment. Please try again.'));
    }
  }

  // ---- provider notifications --------------------------------------------------------

  /** Offered every notification that matched no booking payment. Returns null when it is not one of ours. */
  private async handleEvent(q: Queryable, event: ProviderEvent, after: Array<() => Promise<void>>): Promise<ProviderEventOutcome | null> {
    if (!event.kind) return null;
    const [found] = await q.query<{ id: string; order_id: string }>(/* sql */ `
      SELECT p.id, p.order_id FROM order_payments p
       WHERE p.provider = $1
         AND (p.id = $2::uuid OR ($3::text IS NOT NULL AND (p.provider_payment_id = $3::text OR p.provider_capture_id = $3::text)))
       ORDER BY (p.id = $2::uuid) DESC NULLS LAST LIMIT 1`, [event.provider, event.attemptId, event.providerPaymentId]);
    if (!found) return null;

    // Order first, then payment: the same order everywhere, so two notifications cannot deadlock.
    const [order] = await q.query<{ id: string; status: OrderStatusName }>(/* sql */ `SELECT id, status FROM orders WHERE id = $1 FOR UPDATE`, [found.order_id]);
    const [payment] = await q.query<PaymentRow>(/* sql */ `
      SELECT id, order_id, provider, status, amount_minor, currency, provider_payment_id, provider_capture_id, provider_customer_id, needs_review
        FROM order_payments WHERE id = $1 FOR UPDATE`, [found.id]);
    if (!order || !payment) return null;

    const mismatch = event.kind === 'CAPTURED' && (event.amountMinor !== payment.amount_minor || event.currency !== payment.currency);
    const decision = decidePaymentEvent(event.kind, payment.status, order.status, mismatch);
    if (decision.outcome !== 'APPLIED') return decision.outcome;

    await q.query(/* sql */ `
      UPDATE order_payments
         SET status = coalesce($2::text, status),
             provider_payment_id = coalesce(provider_payment_id, $3::text),
             provider_customer_id = coalesce($4::text, provider_customer_id),
             provider_refund_id = coalesce($5::text, provider_refund_id),
             captured_at = CASE WHEN $2::text = 'CAPTURED' THEN now() ELSE captured_at END,
             refunded_at = CASE WHEN $2::text = 'REFUNDED' THEN now() ELSE refunded_at END,
             needs_review = needs_review OR $6::boolean,
             failure_reason = CASE WHEN $7::boolean THEN 'AMOUNT_MISMATCH' WHEN $2::text = 'FAILED' THEN $8::text ELSE failure_reason END
       WHERE id = $1`,
      [payment.id, decision.payment, event.providerPaymentId, event.providerCustomerId, event.providerRefundId, decision.review, mismatch, event.eventType.slice(0, 500)]);

    if (mismatch) this.logger.error(`Amount mismatch on order payment ${payment.id}: expected ${payment.amount_minor} ${payment.currency}, got ${event.amountMinor} ${event.currency}. Flagged for review.`);
    if (decision.orderPaid) await q.query(/* sql */ `UPDATE orders SET status = 'PAID', paid_at = now() WHERE id = $1 AND status = 'PENDING_PAYMENT'`, [order.id]);
    if (decision.refundDone) await this.clearRefundOwed(q, order.id);
    if (decision.refund) after.push(() => this.refundPayment(payment.id));
    return 'APPLIED';
  }

  /** The order owes no refund once no captured payment is left to return. */
  private async clearRefundOwed(q: Queryable, orderId: string): Promise<void> {
    await q.query(/* sql */ `
      UPDATE orders o SET refund_needed = false, refunded_at = now()
       WHERE o.id = $1 AND o.refund_needed
         AND NOT EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = o.id AND p.status IN ('CAPTURED','REFUND_PENDING'))`, [orderId]);
  }

  // ---- refunds -------------------------------------------------------------------------

  /** Returns every captured payment of an order that has been cancelled. Safe to call again. */
  async refundOrder(orderId: string): Promise<void> {
    const rows = await this.db.query<{ id: string }>(/* sql */ `SELECT id FROM order_payments WHERE order_id = $1 AND status = 'CAPTURED' AND NOT needs_review`, [orderId]);
    for (const row of rows) await this.refundPayment(row.id);
  }

  async refundPayment(paymentId: string): Promise<void> {
    // Claim first: only one caller can move CAPTURED → REFUND_PENDING, so a refund is never sent twice.
    const [claimed] = await this.db.query<PaymentRow>(/* sql */ `
      UPDATE order_payments SET status = 'REFUND_PENDING'
       WHERE id = $1 AND status = 'CAPTURED' AND NOT needs_review
      RETURNING id, order_id, provider, status, amount_minor, currency, provider_payment_id, provider_capture_id, provider_customer_id, needs_review`, [paymentId]);
    if (!claimed) return;
    if (!claimed.provider_payment_id) {
      await this.putBack(claimed.id, 'NO_PROVIDER_PAYMENT_ID');
      return;
    }
    try {
      const result = await this.gateways.get(claimed.provider).refund({
        attemptId: claimed.id,
        providerPaymentId: claimed.provider_payment_id,
        providerCaptureId: claimed.provider_capture_id,
        providerCustomerId: claimed.provider_customer_id,
        amountMinor: claimed.amount_minor,
        currency: claimed.currency,
      });
      if (result.final) {
        await this.db.tx(async (q) => {
          await q.query(/* sql */ `SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [claimed.order_id]);
          await q.query(/* sql */ `
            UPDATE order_payments SET status = 'REFUNDED', refunded_at = now(), provider_refund_id = coalesce($2::text, provider_refund_id)
             WHERE id = $1 AND status = 'REFUND_PENDING'`, [claimed.id, result.reference]);
          await this.clearRefundOwed(q, claimed.order_id);
        });
      } else if (result.reference) {
        await this.db.query(/* sql */ `UPDATE order_payments SET provider_refund_id = $2 WHERE id = $1`, [claimed.id, result.reference]);
      }
    } catch (error) {
      await this.putBack(claimed.id, errorMessage(error).slice(0, 500));
      this.logger.error(`Refund of order payment ${claimed.id} failed: ${errorMessage(error)}. Flagged for review.`);
    }
  }

  private async putBack(paymentId: string, reason: string): Promise<void> {
    await this.db.query(/* sql */ `
      UPDATE order_payments SET status = 'CAPTURED', needs_review = true, failure_reason = $2 WHERE id = $1 AND status = 'REFUND_PENDING'`, [paymentId, reason]);
  }

  /**
   * Safety net, run every minute: sends refunds that are owed but were never sent (a crash after cancelling),
   * and flags refunds the provider has not confirmed after half an hour.
   */
  async sweep(): Promise<{ sent: number; flagged: number }> {
    const owed = await this.db.query<{ id: string }>(/* sql */ `
      SELECT p.id FROM order_payments p JOIN orders o ON o.id = p.order_id
       WHERE p.status = 'CAPTURED' AND NOT p.needs_review AND o.status IN ('CANCELLED','EXPIRED')
       LIMIT 20`);
    for (const row of owed) await this.refundPayment(row.id);
    const flagged = await this.db.query<{ id: string }>(/* sql */ `
      UPDATE order_payments SET needs_review = true, failure_reason = 'REFUND_NOT_CONFIRMED'
       WHERE status = 'REFUND_PENDING' AND NOT needs_review AND updated_at < now() - interval '30 minutes' RETURNING id`);
    for (const row of flagged) this.logger.error(`Refund of order payment ${row.id} was not confirmed by the provider after 30 minutes. Flagged for review.`);
    return { sent: owed.length, flagged: flagged.length };
  }

  // ---- development stand-in for the provider ---------------------------------------------

  /** Plays the provider's part for a mock order payment. Disabled unless PAYMENT_PROVIDER=mock. */
  async simulate(paymentId: string, outcome: 'CAPTURED' | 'FAILED'): Promise<ProviderEventOutcome> {
    this.payments.assertMockEnabled();
    const [payment] = await this.db.query<{ amount_minor: number; currency: string; provider_payment_id: string | null }>(/* sql */ `
      SELECT amount_minor, currency, provider_payment_id FROM order_payments WHERE id = $1 AND provider = 'mock'`, [paymentId]);
    if (!payment) throw new NotFoundException(apiError('PAYMENT_NOT_FOUND', 'Mock order payment not found'));
    return this.payments.applyProviderEvent({
      provider: 'mock',
      eventKey: `order:${paymentId}:${outcome}`,
      eventType: `mock:${outcome}`,
      kind: outcome,
      attemptId: paymentId,
      providerPaymentId: payment.provider_payment_id,
      providerRefundId: null,
      providerCustomerId: null,
      amountMinor: payment.amount_minor,
      currency: payment.currency,
      payload: { simulated: true, outcome },
    });
  }
}
