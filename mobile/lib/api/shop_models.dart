/// Data for the gear shop (`/v1/shop`, `/v1/manager/.../shop`).
library;

import 'models.dart';

class Product {
  Product({
    required this.id,
    required this.name,
    required this.description,
    required this.category,
    required this.priceMinor,
    required this.inStock,
    required this.stock,
    required this.maxQuantity,
    required this.venueId,
    required this.venueName,
    required this.currency,
    required this.isActive,
  });

  /// Works for both the customer list (`in_stock`, `venue_name`, `currency`) and the manager list (`stock`, `is_active`).
  factory Product.fromJson(Map<String, dynamic> json) {
    final stock = asInt(json['stock']);
    return Product(
      id: asString(json['id']),
      name: asString(json['name']),
      description: json['description'] == null ? null : asString(json['description']),
      category: json['category'] == null ? null : asString(json['category']),
      priceMinor: asInt(json['price_minor']),
      inStock: json['in_stock'] == null ? stock > 0 : json['in_stock'] == true,
      stock: stock,
      maxQuantity: json['max_quantity'] == null ? stock.clamp(0, 20) : asInt(json['max_quantity']),
      venueId: asString(json['venue_id']),
      venueName: asString(json['venue_name']),
      currency: asString(json['currency']),
      isActive: json['is_active'] != false,
    );
  }

  final String id;
  final String name;
  final String? description;
  final String? category;
  final int priceMinor;
  final bool inStock;
  final int stock; // manager list only
  final int maxQuantity; // most the customer can add right now
  final String venueId;
  final String venueName;
  final String currency; // empty on the manager list: the venue's currency applies
  final bool isActive;
}

class OrderItem {
  OrderItem({required this.productId, required this.name, required this.unitPriceMinor, required this.quantity});

  factory OrderItem.fromJson(Map<String, dynamic> json) => OrderItem(
        productId: asString(json['product_id']),
        name: asString(json['name']),
        unitPriceMinor: asInt(json['unit_price_minor']),
        quantity: asInt(json['quantity'], 1),
      );

  final String productId;
  final String name;
  final int unitPriceMinor;
  final int quantity;
}

class ShopOrder {
  ShopOrder({
    required this.id,
    required this.status,
    required this.currency,
    required this.totalMinor,
    required this.pickupCode,
    required this.venueName,
    required this.createdAt,
    required this.paymentExpiresAt,
    required this.refundNeeded,
    required this.items,
    this.refundedAt,
    this.customerName = '',
    this.customerPhone = '',
  });

  factory ShopOrder.fromJson(Map<String, dynamic> json) => ShopOrder(
        id: asString(json['id']),
        status: asString(json['status']),
        currency: asString(json['currency']),
        totalMinor: asInt(json['total_minor']),
        pickupCode: asString(json['pickup_code']),
        venueName: asString(json['venue_name']),
        createdAt: asDate(json['created_at']),
        paymentExpiresAt: asDate(json['payment_expires_at']),
        refundNeeded: json['refund_needed'] == true,
        refundedAt: asDateOrNull(json['refunded_at']),
        items: asMapList(json['items']).map(OrderItem.fromJson).toList(),
        customerName: asString(json['customer_name']),
        customerPhone: asString(json['customer_phone']),
      );

  final String id;
  final String status; // PENDING_PAYMENT, PAID, READY, COLLECTED, CANCELLED or EXPIRED
  final String currency;
  final int totalMinor;
  final String pickupCode;
  final String venueName;
  final DateTime createdAt;
  final DateTime paymentExpiresAt;
  final bool refundNeeded;
  final DateTime? refundedAt; // set once a cancelled order's payment has gone back to the customer
  final List<OrderItem> items;
  final String customerName;
  final String customerPhone;

  bool get awaitingPayment => status == 'PENDING_PAYMENT';

  /// The customer shows the code only once the order is paid and until it is handed over.
  bool get showsCode => status == 'PAID' || status == 'READY';

  /// The customer may cancel until the venue has set the order aside.
  bool get customerCanCancel => status == 'PENDING_PAYMENT' || status == 'PAID';

  int get itemCount => items.fold(0, (sum, item) => sum + item.quantity);
}

/// What `POST /shop/orders/:id/pay` returns: where to send the customer to pay.
class OrderPayment {
  OrderPayment({required this.paymentId, required this.provider, required this.checkoutUrl, required this.amountMinor, required this.currency});

  factory OrderPayment.fromJson(Map<String, dynamic> json) => OrderPayment(
        paymentId: asString(json['payment_id']),
        provider: asString(json['provider']),
        checkoutUrl: asString(json['checkout_url']),
        amountMinor: asInt(json['amount_minor']),
        currency: asString(json['currency']),
      );

  final String paymentId;
  final String provider;
  final String checkoutUrl;
  final int amountMinor;
  final String currency;

  /// The server is in test mode: no payment page exists, the app plays the provider's part.
  bool get isMock => provider == 'mock';
}
