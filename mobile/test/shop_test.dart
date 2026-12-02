// Unit tests for the gear shop in the app: reading products and orders, and the requests sent.
import 'dart:convert';

import 'package:akaz_sports_hub/api/api_client.dart';
import 'package:akaz_sports_hub/api/shop_models.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

http.Response _json(Object body) => http.Response(jsonEncode(body), 200, headers: {'content-type': 'application/json'});

ApiClient _api(Future<http.Response> Function(http.Request) handler) => ApiClient(baseUrl: 'http://api.test', httpClient: MockClient(handler));

Map<String, Object?> _order(String status, {bool refund = false}) => {
      'id': 'o1', 'status': status, 'currency': 'QAR', 'total_minor': '24000', 'pickup_code': '000042', 'venue_name': 'Arena',
      'created_at': '2026-12-02T10:00:00.000Z', 'payment_expires_at': '2026-12-02T10:15:00.000Z', 'refund_needed': refund,
      'items': [{'product_id': 'p1', 'name': 'Turf shoes', 'unit_price_minor': '12000', 'quantity': 2}],
      'customer_name': 'Sara', 'customer_phone': '+97455500010',
    };

void main() {
  test('products for sale are read with stock and venue', () async {
    final api = _api((request) async {
      expect(request.url.path, '/v1/shop/products');
      return _json([
        {'id': 'p1', 'name': 'Turf shoes', 'description': null, 'category': 'Footwear', 'price_minor': '12000', 'in_stock': true, 'max_quantity': 3,
         'venue_id': 'v1', 'venue_name': 'Arena', 'city': 'Doha', 'currency': 'QAR'},
        {'id': 'p2', 'name': 'Socks', 'category': null, 'price_minor': 2500, 'in_stock': false, 'max_quantity': 0, 'venue_id': 'v1', 'venue_name': 'Arena', 'currency': 'QAR'},
      ]);
    });
    final products = await api.shopProducts();
    expect(products[0].priceMinor, 12000);
    expect(products[0].maxQuantity, 3);
    expect(products[0].description, isNull);
    expect(products[1].inStock, false);
  });

  test('the manager list reads stock and whether the product is on sale', () {
    final p = Product.fromJson({'id': 'p', 'name': 'Ball', 'price_minor': 5000, 'stock': 40, 'is_active': false});
    expect(p.stock, 40);
    expect(p.isActive, false);
    expect(p.inStock, true);
    expect(p.maxQuantity, 20);
  });

  test('placing an order sends the venue and each product with its quantity, and returns the id', () async {
    final api = _api((request) async {
      expect(request.method, 'POST');
      expect(request.url.path, '/v1/shop/orders');
      expect(jsonDecode(request.body), {
        'venue_id': 'v1',
        'items': [
          {'product_id': 'p1', 'quantity': 2},
          {'product_id': 'p2', 'quantity': 1},
        ],
      });
      return _json({'id': 'o1'});
    });
    expect(await api.placeOrder('v1', {'p1': 2, 'p2': 1}), 'o1');
  });

  test('an order is read with its items, code and state helpers', () async {
    final api = _api((request) async => _json(_order('PAID')));
    final order = await api.myOrder('o1');
    expect(order.totalMinor, 24000);
    expect(order.itemCount, 2);
    expect(order.items.single.unitPriceMinor, 12000);
    expect(order.showsCode, true);
    expect(order.customerCanCancel, true);
    expect(order.awaitingPayment, false);
    expect(order.customerName, 'Sara');
  });

  test('which orders show the code and can be cancelled', () {
    ShopOrder of(String status) => ShopOrder.fromJson(_order(status));
    expect(of('PENDING_PAYMENT').showsCode, false);
    expect(of('PENDING_PAYMENT').awaitingPayment, true);
    expect(of('READY').showsCode, true);
    expect(of('READY').customerCanCancel, false);
    expect(of('COLLECTED').showsCode, false);
    expect(of('CANCELLED').customerCanCancel, false);
    expect(ShopOrder.fromJson(_order('CANCELLED', refund: true)).refundNeeded, true);
  });

  test('the hand-over request carries the pickup code', () async {
    final seen = <String>[];
    final api = _api((request) async {
      seen.add('${request.method} ${request.url.path} ${request.body}');
      return _json({'id': 'o1'});
    });
    await api.collectOrder('o1', '000042');
    await api.markOrderReady('o1');
    expect(seen[0], 'POST /v1/manager/shop/orders/o1/collect {"code":"000042"}');
    expect(seen[1], startsWith('POST /v1/manager/shop/orders/o1/ready'));
  });

  test('a product is created and changed with only the fields sent', () async {
    final seen = <String>[];
    final api = _api((request) async {
      seen.add('${request.method} ${request.url.path} ${request.body}');
      return _json({'id': 'p1'});
    });
    await api.createProduct('v1', {'name': 'Ball', 'price_minor': 5000, 'stock': 10});
    await api.updateProduct('p1', {'stock': 7});
    expect(seen[0], 'POST /v1/manager/venues/v1/shop/products {"name":"Ball","price_minor":5000,"stock":10}');
    expect(seen[1], 'PATCH /v1/manager/shop/products/p1 {"stock":7}');
  });

  test('paying an order opens a payment and reads where to send the customer', () async {
    final api = _api((request) async {
      expect(request.method, 'POST');
      expect(request.url.path, '/v1/shop/orders/o1/pay');
      return _json({'payment_id': 'pay1', 'provider': 'tap', 'checkout_url': 'https://pay.example/x', 'amount_minor': '24000', 'currency': 'QAR'});
    });
    final payment = await api.startOrderPayment('o1');
    expect(payment.paymentId, 'pay1');
    expect(payment.checkoutUrl, 'https://pay.example/x');
    expect(payment.amountMinor, 24000);
    expect(payment.isMock, false);
  });

  test('a test-mode payment is played out with the outcome the tester picks', () async {
    final bodies = <String>[];
    final api = _api((request) async {
      bodies.add('${request.url.path} ${request.body}');
      return _json({'outcome': 'APPLIED'});
    });
    await api.simulateOrderPayment('pay1', succeed: true);
    await api.simulateOrderPayment('pay1', succeed: false);
    expect(bodies[0], '/v1/dev/shop/payments/pay1/simulate {"outcome":"CAPTURED"}');
    expect(bodies[1], '/v1/dev/shop/payments/pay1/simulate {"outcome":"FAILED"}');
    expect(OrderPayment.fromJson({'payment_id': 'p', 'provider': 'mock'}).isMock, true);
  });

  test('a cancelled order shows whether its money has been returned', () {
    final waiting = ShopOrder.fromJson(_order('CANCELLED', refund: true));
    expect(waiting.refundNeeded, true);
    expect(waiting.refundedAt, isNull);
    final returned = ShopOrder.fromJson({..._order('CANCELLED'), 'refunded_at': '2026-12-02T11:00:00.000Z'});
    expect(returned.refundNeeded, false);
    expect(returned.refundedAt, isNotNull);
  });
}
