import { randomInt } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown, UnprocessableEntityException } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { apiError, errorMessage } from '../common/api-error';
import { platformFeeMinor } from '../common/money';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { DatabaseService, PG_UNIQUE_VIOLATION, pgErrorCode, Queryable } from '../database/database.service';
import { queuePushes } from '../notifications/outbox';
import { toLocale } from '../notifications/templates';
import { OrderPaymentsService } from './order-payments.service';
import { BrowseProductsDto, CreateProductDto, OrdersQueryDto, PlaceOrderDto, UpdateProductDto } from './dto/shop.dto';
import { mergeCart, orderTotal, OrderStatus, PAYMENT_WINDOW_MINUTES, pickupCode } from './shop';

const ORDER_COLUMNS = /* sql */ `
  o.id, o.status, o.currency, o.total_minor, o.pickup_code, o.payment_expires_at, o.paid_at, o.ready_at, o.collected_at,
  o.cancelled_at, o.cancel_reason, o.refund_needed, o.refunded_at, o.created_at, v.name AS venue_name, o.venue_id`;

const ORDER_ITEMS = /* sql */ `
  coalesce((SELECT json_agg(json_build_object('product_id', i.product_id, 'name', i.product_name,
                                              'unit_price_minor', i.unit_price_minor, 'quantity', i.quantity) ORDER BY i.product_name)
              FROM order_items i WHERE i.order_id = o.id), '[]'::json) AS items`;

@Injectable()
export class ShopService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ShopService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly orderPayments: OrderPaymentsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Once a minute: gives stock back from unpaid orders and sends any refunds still owed. Orders are also expired whenever they are read or placed. */
  onApplicationBootstrap(): void {
    if (!this.config.runWorkers) return;
    this.timer = setInterval(() => {
      this.expireUnpaid().catch((error: unknown) => this.logger.warn(`Expiring unpaid orders failed: ${errorMessage(error)}`));
      this.orderPayments.sweep().catch((error: unknown) => this.logger.warn(`Order refund sweep failed: ${errorMessage(error)}`));
    }, 60_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ---- ownership -----------------------------------------------------------------

  private async ownVenue(q: Queryable, venueId: string, user: AuthUser) {
    const [venue] = await q.query<{ id: string }>(/* sql */ `SELECT id FROM venues WHERE id = $1 AND manager_user_id = $2`, [venueId, user.id]);
    if (!venue) throw new NotFoundException(apiError('VENUE_NOT_FOUND', 'Venue not found'));
    return venue;
  }

  // ---- stock ---------------------------------------------------------------------

  private async giveStockBack(q: Queryable, orderIds: string[]): Promise<void> {
    if (orderIds.length === 0) return;
    await q.query(/* sql */ `
      UPDATE products p SET stock = p.stock + t.qty
        FROM (SELECT product_id, sum(quantity)::int AS qty FROM order_items WHERE order_id = ANY($1::uuid[]) GROUP BY product_id) t
       WHERE p.id = t.product_id`, [orderIds]);
  }

  /** Orders still unpaid after the payment window are closed and their stock goes back on the shelf. */
  async expireUnpaid(): Promise<number> {
    return this.db.tx(async (q) => {
      const rows = await q.query<{ id: string }>(/* sql */ `
        UPDATE orders SET status = 'EXPIRED'
         WHERE status = 'PENDING_PAYMENT' AND payment_expires_at <= now() RETURNING id`);
      await this.giveStockBack(q, rows.map((r) => r.id));
      return rows.length;
    });
  }

  // ---- venue manager: products ---------------------------------------------------

  async managerProducts(venueId: string, user: AuthUser) {
    await this.ownVenue(this.db, venueId, user);
    return this.db.query(/* sql */ `
      SELECT id, name, description, category, price_minor, stock, is_active FROM products
       WHERE venue_id = $1 ORDER BY is_active DESC, category NULLS LAST, name`, [venueId]);
  }

  async createProduct(venueId: string, dto: CreateProductDto, user: AuthUser) {
    await this.ownVenue(this.db, venueId, user);
    try {
      const [row] = await this.db.query<{ id: string }>(/* sql */ `
        INSERT INTO products (venue_id, name, description, category, price_minor, stock) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [venueId, dto.name.trim(), dto.description ?? null, dto.category ?? null, dto.price_minor, dto.stock]);
      return { id: row.id };
    } catch (error) {
      if (pgErrorCode(error) === PG_UNIQUE_VIOLATION) throw new ConflictException(apiError('PRODUCT_NAME_TAKEN', 'This venue already sells a product with that name'));
      throw error;
    }
  }

  async updateProduct(productId: string, dto: UpdateProductDto, user: AuthUser) {
    const columns = ['name', 'description', 'category', 'price_minor', 'stock', 'is_active'] as const;
    const sets: string[] = [];
    const values: unknown[] = [productId, user.id];
    for (const column of columns) {
      const value = dto[column];
      if (value === undefined) continue;
      values.push(typeof value === 'string' ? value.trim() : value);
      sets.push(`${column} = $${values.length}`);
    }
    if (sets.length === 0) throw new UnprocessableEntityException(apiError('NOTHING_TO_UPDATE', 'No changes were sent'));
    try {
      const rows = await this.db.query<{ id: string }>(/* sql */ `
        UPDATE products p SET ${sets.join(', ')} FROM venues v
         WHERE p.id = $1 AND v.id = p.venue_id AND v.manager_user_id = $2 RETURNING p.id`, values);
      if (rows.length === 0) throw new NotFoundException(apiError('PRODUCT_NOT_FOUND', 'Product not found'));
      return { id: rows[0].id };
    } catch (error) {
      if (pgErrorCode(error) === PG_UNIQUE_VIOLATION) throw new ConflictException(apiError('PRODUCT_NAME_TAKEN', 'This venue already sells a product with that name'));
      throw error;
    }
  }

  // ---- venue manager: orders -----------------------------------------------------

  async managerOrders(venueId: string, query: OrdersQueryDto, user: AuthUser) {
    await this.ownVenue(this.db, venueId, user);
    await this.expireUnpaid();
    return this.db.query(/* sql */ `
      SELECT ${ORDER_COLUMNS}, u.full_name AS customer_name, u.phone_e164 AS customer_phone, ${ORDER_ITEMS}
        FROM orders o JOIN venues v ON v.id = o.venue_id JOIN users u ON u.id = o.user_id
       WHERE o.venue_id = $1 AND ($2::text IS NULL OR o.status = $2)
       ORDER BY (o.status IN ('PAID','READY')) DESC, o.created_at DESC LIMIT 200`, [venueId, query.status ?? null]);
  }

  /** Moves an order the manager's venue owns from one of `from` to `to`. */
  private async managerMove(orderId: string, from: OrderStatus[], to: OrderStatus, user: AuthUser, extra = '', params: unknown[] = []) {
    const rows = await this.db.tx(async (q) => {
      const moved = await q.query<{ id: string }>(/* sql */ `
        UPDATE orders o SET status = $3, ${to === 'READY' ? 'ready_at = now()' : 'collected_at = now()'} ${extra}
          FROM venues v
         WHERE o.id = $1 AND v.id = o.venue_id AND v.manager_user_id = $2 AND o.status = ANY($4::text[]) RETURNING o.id`,
        [orderId, user.id, to, from, ...params]);
      if (moved.length > 0 && to === 'READY') {
        const [who] = await q.query<{ user_id: string; locale: string; venue: string; pickup_code: string }>(/* sql */ `
          SELECT o.user_id, u.locale, v.name AS venue, o.pickup_code
            FROM orders o JOIN users u ON u.id = o.user_id JOIN venues v ON v.id = o.venue_id WHERE o.id = $1`, [orderId]);
        if (who) await queuePushes(q, [{ userId: who.user_id, kind: 'ORDER_READY', vars: { venue: who.venue, code: who.pickup_code }, locale: toLocale(who.locale) }]);
      }
      return moved;
    });
    if (rows.length > 0) return { id: rows[0].id, status: to };
    const [found] = await this.db.query<{ status: OrderStatus }>(/* sql */ `
      SELECT o.status FROM orders o JOIN venues v ON v.id = o.venue_id WHERE o.id = $1 AND v.manager_user_id = $2`, [orderId, user.id]);
    if (!found) throw new NotFoundException(apiError('ORDER_NOT_FOUND', 'Order not found'));
    throw new ConflictException(apiError('ORDER_WRONG_STATE', `This order is ${found.status.toLowerCase().replace('_', ' ')}`));
  }

  markReady(orderId: string, user: AuthUser) {
    return this.managerMove(orderId, ['PAID'], 'READY', user);
  }

  async collect(orderId: string, code: string, user: AuthUser) {
    const [order] = await this.db.query<{ pickup_code: string }>(/* sql */ `
      SELECT o.pickup_code FROM orders o JOIN venues v ON v.id = o.venue_id WHERE o.id = $1 AND v.manager_user_id = $2`, [orderId, user.id]);
    if (!order) throw new NotFoundException(apiError('ORDER_NOT_FOUND', 'Order not found'));
    if (order.pickup_code !== code) throw new UnprocessableEntityException(apiError('WRONG_PICKUP_CODE', 'That is not the pickup code of this order'));
    return this.managerMove(orderId, ['PAID', 'READY'], 'COLLECTED', user);
  }

  /** The venue cancels an order, for example when an item turns out to be unavailable. */
  async managerCancel(orderId: string, reason: string | undefined, user: AuthUser) {
    const [order] = await this.db.query<{ id: string }>(/* sql */ `
      SELECT o.id FROM orders o JOIN venues v ON v.id = o.venue_id WHERE o.id = $1 AND v.manager_user_id = $2`, [orderId, user.id]);
    if (!order) throw new NotFoundException(apiError('ORDER_NOT_FOUND', 'Order not found'));
    return this.cancel(orderId, ['PENDING_PAYMENT', 'PAID', 'READY'], reason ?? 'Cancelled by the venue');
  }

  /** Cancels an order that is in one of `from`. A paid order is flagged so its money is returned. */
  private async cancel(orderId: string, from: OrderStatus[], reason: string) {
    const result = await this.cancelInTx(orderId, from, reason);
    // After the commit, and never allowed to undo the cancellation: if it fails, the sweep tries again.
    try {
      await this.orderPayments.refundOrder(orderId);
    } catch (error) {
      this.logger.error(`Refund for cancelled order ${orderId} failed: ${errorMessage(error)}`);
    }
    return result;
  }

  private async cancelInTx(orderId: string, from: OrderStatus[], reason: string) {
    return this.db.tx(async (q) => {
      const rows = await q.query<{ id: string }>(/* sql */ `
        UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = $3,
               refund_needed = (status IN ('PAID','READY'))
         WHERE id = $1 AND status = ANY($2::text[]) RETURNING id`, [orderId, from, reason]);
      if (rows.length === 0) {
        const [found] = await q.query<{ status: OrderStatus }>(/* sql */ `SELECT status FROM orders WHERE id = $1`, [orderId]);
        if (!found) throw new NotFoundException(apiError('ORDER_NOT_FOUND', 'Order not found'));
        throw new ConflictException(apiError('ORDER_WRONG_STATE', 'This order can no longer be cancelled'));
      }
      await this.giveStockBack(q, [orderId]);
      return { id: orderId, status: 'CANCELLED' as const };
    });
  }

  // ---- customers -----------------------------------------------------------------

  browse(query: BrowseProductsDto) {
    return this.db.query(/* sql */ `
      SELECT p.id, p.name, p.description, p.category, p.price_minor, p.stock > 0 AS in_stock, least(p.stock, 20) AS max_quantity,
             v.id AS venue_id, v.name AS venue_name, v.city, v.currency
        FROM products p JOIN venues v ON v.id = p.venue_id
       WHERE p.is_active AND v.is_active AND ($1::uuid IS NULL OR v.id = $1)
         AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' OR p.category ILIKE '%' || $2 || '%')
       ORDER BY v.name, p.category NULLS LAST, p.name LIMIT 300`, [query.venue_id ?? null, query.q?.trim() || null]);
  }

  async placeOrder(dto: PlaceOrderDto, user: AuthUser) {
    const cart = mergeCart(dto.items);
    if ('problem' in cart) {
      const messages = { EMPTY: 'Add at least one item', TOO_MANY_LINES: 'Too many different items in one order', BAD_QUANTITY: 'Each item can be ordered 1 to 20 at a time' };
      throw new UnprocessableEntityException(apiError(`CART_${cart.problem}`, messages[cart.problem]));
    }
    await this.expireUnpaid();
    return this.db.tx(async (q) => {
      const [venue] = await q.query<{ currency: string; commission_bps: number }>(/* sql */ `
        SELECT currency, commission_bps FROM venues WHERE id = $1 AND is_active`, [dto.venue_id]);
      if (!venue) throw new NotFoundException(apiError('VENUE_NOT_FOUND', 'Venue not found'));

      // Set the stock aside one product at a time, in a fixed order so two orders at once cannot deadlock.
      const taken: { product_id: string; name: string; unit_price_minor: number; quantity: number }[] = [];
      for (const line of [...cart.lines].sort((a, b) => a.product_id.localeCompare(b.product_id))) {
        const [product] = await q.query<{ name: string; price_minor: number }>(/* sql */ `
          UPDATE products SET stock = stock - $3
           WHERE id = $1 AND venue_id = $2 AND is_active AND stock >= $3 RETURNING name, price_minor`, [line.product_id, dto.venue_id, line.quantity]);
        if (!product) {
          const [exists] = await q.query<{ name: string; stock: number }>(/* sql */ `
            SELECT name, stock FROM products WHERE id = $1 AND venue_id = $2 AND is_active`, [line.product_id, dto.venue_id]);
          if (!exists) throw new NotFoundException(apiError('PRODUCT_NOT_FOUND', 'One of these products is no longer sold here'));
          throw new ConflictException(apiError('OUT_OF_STOCK', `Only ${exists.stock} of ${exists.name} left`, { product_id: line.product_id, available: exists.stock }));
        }
        taken.push({ product_id: line.product_id, name: product.name, unit_price_minor: product.price_minor, quantity: line.quantity });
      }

      const total = orderTotal(taken);
      const [order] = await q.query<{ id: string }>(/* sql */ `
        INSERT INTO orders (user_id, venue_id, currency, total_minor, platform_fee_minor, pickup_code, payment_expires_at)
        VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(mins => $7)) RETURNING id`,
        [user.id, dto.venue_id, venue.currency, total, platformFeeMinor(total, venue.commission_bps), pickupCode(randomInt), PAYMENT_WINDOW_MINUTES]);
      for (const item of taken) {
        await q.query(/* sql */ `
          INSERT INTO order_items (order_id, product_id, product_name, unit_price_minor, quantity) VALUES ($1,$2,$3,$4,$5)`,
          [order.id, item.product_id, item.name, item.unit_price_minor, item.quantity]);
      }
      return { id: order.id };
    });
  }

  async myOrders(user: AuthUser) {
    await this.expireUnpaid();
    return this.db.query(/* sql */ `
      SELECT ${ORDER_COLUMNS}, ${ORDER_ITEMS}
        FROM orders o JOIN venues v ON v.id = o.venue_id WHERE o.user_id = $1 ORDER BY o.created_at DESC LIMIT 100`, [user.id]);
  }

  async myOrder(orderId: string, user: AuthUser) {
    await this.expireUnpaid();
    const [order] = await this.db.query(/* sql */ `
      SELECT ${ORDER_COLUMNS}, ${ORDER_ITEMS}
        FROM orders o JOIN venues v ON v.id = o.venue_id WHERE o.id = $1 AND o.user_id = $2`, [orderId, user.id]);
    if (!order) throw new NotFoundException(apiError('ORDER_NOT_FOUND', 'Order not found'));
    return order;
  }

  /** A customer can cancel until the venue has set the order aside (READY). */
  async cancelMine(orderId: string, user: AuthUser) {
    const [own] = await this.db.query(/* sql */ `SELECT 1 FROM orders WHERE id = $1 AND user_id = $2`, [orderId, user.id]);
    if (!own) throw new NotFoundException(apiError('ORDER_NOT_FOUND', 'Order not found'));
    return this.cancel(orderId, ['PENDING_PAYMENT', 'PAID'], 'Cancelled by the customer');
  }

  // ---- paying ----------------------------------------------------------------------

  /** Opens the provider's payment page for one of the caller's unpaid orders. */
  async startPayment(orderId: string, user: AuthUser) {
    await this.expireUnpaid();
    return this.orderPayments.start(orderId, user);
  }

  /** Test-mode stand-in for the provider's notification. Answers 404 unless PAYMENT_PROVIDER=mock. */
  simulatePayment(paymentId: string, outcome: 'CAPTURED' | 'FAILED') {
    return this.orderPayments.simulate(paymentId, outcome);
  }
}
