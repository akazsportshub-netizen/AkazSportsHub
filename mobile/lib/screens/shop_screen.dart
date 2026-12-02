import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/shop_models.dart';
import '../l10n/app_strings.dart';
import '../util/format.dart';
import '../widgets.dart';

/// The gear shop for customers: browse what venues sell, fill a basket from one venue, order, collect at the venue.
class ShopScreen extends StatefulWidget {
  const ShopScreen({super.key, required this.api});

  final ApiClient api;

  @override
  State<ShopScreen> createState() => _ShopScreenState();
}

class _ShopScreenState extends State<ShopScreen> {
  late Future<List<Product>> _future = widget.api.shopProducts();
  final Map<String, int> _cart = {};
  List<Product> _products = const [];
  bool _placing = false;

  void _reload() => setState(() { _future = widget.api.shopProducts(); });

  Product? _find(String id) {
    for (final p in _products) {
      if (p.id == id) return p;
    }
    return null;
  }

  String? get _cartVenueId => _cart.isEmpty ? null : _find(_cart.keys.first)?.venueId;

  int get _cartTotal => _cart.entries.fold(0, (sum, e) => sum + (_find(e.key)?.priceMinor ?? 0) * e.value);

  int get _cartCount => _cart.values.fold(0, (sum, n) => sum + n);

  void _change(Product product, int by) {
    final inCart = _cart[product.id] ?? 0;
    final next = inCart + by;
    if (by > 0 && _cartVenueId != null && _cartVenueId != product.venueId) {
      showMessage(context, context.t('shop_one_venue'));
      return;
    }
    if (next < 0 || next > product.maxQuantity) return;
    setState(() {
      if (next == 0) {
        _cart.remove(product.id);
      } else {
        _cart[product.id] = next;
      }
    });
  }

  Future<void> _order() async {
    final venueId = _cartVenueId;
    if (venueId == null) return;
    setState(() { _placing = true; });
    try {
      final id = await widget.api.placeOrder(venueId, Map.of(_cart));
      if (!mounted) return;
      setState(() { _cart.clear(); _placing = false; });
      await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => OrderScreen(api: widget.api, orderId: id)));
      if (mounted) _reload();
    } on ApiException catch (error) {
      if (!mounted) return;
      setState(() { _placing = false; });
      showMessage(context, error.message);
      _reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(context.t('shop_title')),
        actions: [
          IconButton(
            tooltip: context.t('shop_my_orders'),
            icon: const Icon(Icons.receipt_long_outlined),
            onPressed: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => _MyOrdersScreen(api: widget.api))),
          ),
        ],
      ),
      bottomNavigationBar: _cart.isEmpty
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: FilledButton(
                  onPressed: _placing ? null : _order,
                  child: Text(context.t('shop_place_order', {
                    'n': _cartCount,
                    'total': formatMoney(_cartTotal, _find(_cart.keys.first)?.currency ?? ''),
                  })),
                ),
              ),
            ),
      body: FutureBuilder<List<Product>>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (snapshot.hasError) return ErrorRetry(message: '${snapshot.error}', onRetry: _reload);
          _products = snapshot.data!;
          _cart.removeWhere((id, _) => _find(id) == null);
          if (_products.isEmpty) return EmptyState(icon: Icons.shopping_bag_outlined, message: context.t('shop_empty'));
          final children = <Widget>[];
          String? venue;
          for (final p in _products) {
            if (p.venueName != venue) {
              venue = p.venueName;
              children.add(Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(4, 12, 4, 4),
                child: Text(p.venueName, style: Theme.of(context).textTheme.titleMedium),
              ));
            }
            final n = _cart[p.id] ?? 0;
            children.add(Card(
              child: ListTile(
                title: Text(p.name),
                subtitle: Text([
                  if (p.category != null && p.category!.isNotEmpty) p.category!,
                  if (p.description != null && p.description!.isNotEmpty) p.description!,
                  formatMoney(p.priceMinor, p.currency),
                ].join('\n')),
                isThreeLine: p.category != null || p.description != null,
                trailing: !p.inStock
                    ? Text(context.t('shop_sold_out'))
                    : Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (n > 0) IconButton(icon: const Icon(Icons.remove_circle_outline), onPressed: () => _change(p, -1)),
                          if (n > 0) Text('$n'),
                          IconButton(icon: const Icon(Icons.add_circle_outline), onPressed: n >= p.maxQuantity ? null : () => _change(p, 1)),
                        ],
                      ),
              ),
            ));
          }
          return ListView(padding: const EdgeInsets.fromLTRB(12, 0, 12, 24), children: children);
        },
      ),
    );
  }
}

class _MyOrdersScreen extends StatefulWidget {
  const _MyOrdersScreen({required this.api});

  final ApiClient api;

  @override
  State<_MyOrdersScreen> createState() => _MyOrdersScreenState();
}

class _MyOrdersScreenState extends State<_MyOrdersScreen> {
  late Future<List<ShopOrder>> _future = widget.api.myOrders();

  Future<void> _reload() async {
    final next = widget.api.myOrders();
    setState(() { _future = next; });
    await next.then((_) {}, onError: (Object _) {});
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(context.t('shop_my_orders'))),
      body: FutureBuilder<List<ShopOrder>>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (snapshot.hasError) return ErrorRetry(message: '${snapshot.error}', onRetry: _reload);
          final orders = snapshot.data!;
          if (orders.isEmpty) return EmptyState(icon: Icons.receipt_long_outlined, message: context.t('shop_no_orders'));
          return RefreshIndicator(
            onRefresh: _reload,
            child: ListView(
              children: [
                for (final o in orders)
                  ListTile(
                    title: Text('${o.venueName} · ${context.t('shop_items', {'n': o.itemCount})}'),
                    subtitle: Text('${formatMoney(o.totalMinor, o.currency)} · ${o.items.map((i) => i.name).join(', ')}', maxLines: 2, overflow: TextOverflow.ellipsis),
                    trailing: StatusChip(o.status),
                    onTap: () async {
                      await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => OrderScreen(api: widget.api, orderId: o.id)));
                      if (mounted) await _reload();
                    },
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}

/// One order: what was bought, the pickup code, and paying or cancelling.
class OrderScreen extends StatefulWidget {
  const OrderScreen({super.key, required this.api, required this.orderId});

  final ApiClient api;
  final String orderId;

  @override
  State<OrderScreen> createState() => _OrderScreenState();
}

class _OrderScreenState extends State<OrderScreen> {
  late Future<ShopOrder> _future = widget.api.myOrder(widget.orderId);
  bool _busy = false;

  void _reload() => setState(() { _future = widget.api.myOrder(widget.orderId); });

  Future<void> _run(Future<void> Function() action) async {
    setState(() { _busy = true; });
    try {
      await action();
    } on ApiException catch (error) {
      if (mounted) showMessage(context, error.message);
    }
    if (mounted) {
      setState(() { _busy = false; });
      _reload();
    }
  }

  Future<void> _cancel(ShopOrder order) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(context.t('shop_cancel_title')),
        content: Text(order.status == 'PAID' ? context.t('shop_cancel_paid') : context.t('shop_cancel_unpaid')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(context.t('shop_keep'))),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(context.t('shop_cancel_order'))),
        ],
      ),
    );
    if (yes == true) await _run(() => widget.api.cancelMyOrder(order.id));
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(context.t('shop_order'))),
      body: FutureBuilder<ShopOrder>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (snapshot.hasError) return ErrorRetry(message: '${snapshot.error}', onRetry: _reload);
          final order = snapshot.data!;
          final minutesLeft = order.paymentExpiresAt.difference(DateTime.now().toUtc()).inMinutes;
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Row(children: [Expanded(child: Text(order.venueName, style: theme.textTheme.titleLarge)), StatusChip(order.status)]),
              const SizedBox(height: 12),
              for (final i in order.items)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  title: Text('${i.quantity} × ${i.name}'),
                  trailing: Text(formatMoney(i.unitPriceMinor * i.quantity, order.currency)),
                ),
              const Divider(),
              Align(
                alignment: AlignmentDirectional.centerEnd,
                child: Text(formatMoney(order.totalMinor, order.currency), style: theme.textTheme.titleMedium),
              ),
              const SizedBox(height: 16),
              if (order.showsCode) ...[
                Text(context.t('shop_pickup_code'), style: theme.textTheme.titleSmall, textAlign: TextAlign.center),
                Directionality(
                  textDirection: TextDirection.ltr,
                  child: SelectableText(order.pickupCode, style: theme.textTheme.displaySmall?.copyWith(letterSpacing: 6, fontWeight: FontWeight.bold), textAlign: TextAlign.center),
                ),
                Text(order.status == 'READY' ? context.t('shop_ready_note') : context.t('shop_paid_note'), textAlign: TextAlign.center),
              ],
              if (order.awaitingPayment) ...[
                Text(minutesLeft > 0 ? context.t('shop_pay_within', {'n': minutesLeft}) : context.t('shop_pay_expiring')),
                const SizedBox(height: 8),
                FilledButton(onPressed: _busy ? null : () => _run(() => widget.api.payOrderInTestMode(order.id)), child: Text(context.t('shop_pay_test'))),
                Padding(padding: const EdgeInsets.only(top: 4), child: Text(context.t('shop_test_note'), style: theme.textTheme.bodySmall)),
              ],
              if (order.status == 'COLLECTED') Text(context.t('shop_collected_note'), textAlign: TextAlign.center),
              if (order.status == 'EXPIRED') Text(context.t('shop_expired_note'), textAlign: TextAlign.center),
              if (order.status == 'CANCELLED') Text(order.refundNeeded ? context.t('shop_refund_note') : context.t('shop_cancelled_note'), textAlign: TextAlign.center),
              const SizedBox(height: 24),
              if (order.customerCanCancel)
                OutlinedButton(
                  style: OutlinedButton.styleFrom(foregroundColor: theme.colorScheme.error),
                  onPressed: _busy ? null : () => _cancel(order),
                  child: Text(context.t('shop_cancel_order')),
                ),
            ],
          );
        },
      ),
    );
  }
}
