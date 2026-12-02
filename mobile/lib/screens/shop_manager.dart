import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/manager_models.dart';
import '../api/shop_models.dart';
import '../l10n/app_strings.dart';
import '../util/format.dart';
import '../widgets.dart';

/// The Shop tab of the venue console: what the venue sells, and the orders to hand over.
class ShopTab extends StatefulWidget {
  const ShopTab({super.key, required this.api, required this.venue});

  final ApiClient api;
  final ManagerVenue venue;

  @override
  State<ShopTab> createState() => _ShopTabState();
}

class _ShopTabState extends State<ShopTab> {
  late Future<List<Product>> _future = widget.api.managerProducts(widget.venue.id);

  Future<void> _reload() async {
    final next = widget.api.managerProducts(widget.venue.id);
    setState(() { _future = next; });
    await next.then((_) {}, onError: (Object _) {});
  }

  Future<void> _edit([Product? product]) async {
    final fields = await showDialog<Map<String, Object?>>(
      context: context,
      builder: (_) => _ProductDialog(currency: widget.venue.currency, product: product),
    );
    if (fields == null || fields.isEmpty || !mounted) return;
    try {
      if (product == null) {
        await widget.api.createProduct(widget.venue.id, fields);
      } else {
        await widget.api.updateProduct(product.id, fields);
      }
      if (!mounted) return;
      showMessage(context, context.t('mgr_saved'));
      await _reload();
    } on ApiException catch (error) {
      if (mounted) showMessage(context, error.message);
    }
  }

  Future<void> _orders() => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => _OrdersScreen(api: widget.api, venue: widget.venue)));

  @override
  Widget build(BuildContext context) {
    final currency = widget.venue.currency;
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(onPressed: _edit, icon: const Icon(Icons.add), label: Text(context.t('shop_add_product'))),
      body: FutureBuilder<List<Product>>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (snapshot.hasError) return ErrorRetry(message: '${snapshot.error}', onRetry: _reload);
          final products = snapshot.data!;
          return RefreshIndicator(
            onRefresh: _reload,
            child: ListView(
              padding: const EdgeInsets.only(bottom: 88),
              children: [
                ListTile(
                  leading: const Icon(Icons.inventory_2_outlined),
                  title: Text(context.t('shop_orders')),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: _orders,
                ),
                const Divider(height: 1),
                if (products.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.t('shop_mgr_empty'), textAlign: TextAlign.center)),
                for (final p in products)
                  ListTile(
                    onTap: () => _edit(p),
                    title: Text(p.name),
                    subtitle: Text('${formatMoney(p.priceMinor, currency)} · ${context.t('shop_in_stock', {'n': p.stock})}'
                        '${p.category == null || p.category!.isEmpty ? '' : '\n${p.category}'}'),
                    isThreeLine: p.category != null && p.category!.isNotEmpty,
                    trailing: p.isActive ? const Icon(Icons.edit_outlined) : Text(context.t('mgr_inactive')),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _ProductDialog extends StatefulWidget {
  const _ProductDialog({required this.currency, this.product});

  final String currency;
  final Product? product;

  @override
  State<_ProductDialog> createState() => _ProductDialogState();
}

class _ProductDialogState extends State<_ProductDialog> {
  late final _name = TextEditingController(text: widget.product?.name ?? '');
  late final _category = TextEditingController(text: widget.product?.category ?? '');
  late final _description = TextEditingController(text: widget.product?.description ?? '');
  late final _price = TextEditingController(text: widget.product == null ? '' : minorToPlain(widget.product!.priceMinor, widget.currency));
  late final _stock = TextEditingController(text: '${widget.product?.stock ?? 0}');
  late bool _active = widget.product?.isActive ?? true;
  String? _error;

  @override
  void dispose() {
    for (final c in [_name, _category, _description, _price, _stock]) {
      c.dispose();
    }
    super.dispose();
  }

  void _save() {
    final name = _name.text.trim();
    final price = parseMinor(_price.text, widget.currency);
    final stock = int.tryParse(_stock.text.trim());
    String? problem;
    if (name.isEmpty) {
      problem = context.t('shop_err_name');
    } else if (price == null) {
      problem = context.t('acad_err_price');
    } else if (stock == null || stock < 0 || stock > 100000) {
      problem = context.t('shop_err_stock');
    }
    if (problem != null) {
      setState(() { _error = problem; });
      return;
    }
    final old = widget.product;
    final fields = <String, Object?>{
      if (old == null || name != old.name) 'name': name,
      if (old == null || _category.text.trim() != (old.category ?? '')) if (_category.text.trim().isNotEmpty) 'category': _category.text.trim(),
      if (old == null || _description.text.trim() != (old.description ?? '')) if (_description.text.trim().isNotEmpty) 'description': _description.text.trim(),
      if (old == null || price != old.priceMinor) 'price_minor': price,
      if (old == null || stock != old.stock) 'stock': stock,
      if (old != null && _active != old.isActive) 'is_active': _active,
    };
    Navigator.pop<Map<String, Object?>>(context, fields);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.product == null ? context.t('shop_add_product') : widget.product!.name),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(controller: _name, decoration: InputDecoration(labelText: context.t('shop_product_name'))),
            TextField(controller: _category, decoration: InputDecoration(labelText: context.t('shop_category'))),
            TextField(controller: _description, decoration: InputDecoration(labelText: context.t('shop_description'))),
            TextField(
              controller: _price,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(labelText: context.t('shop_price', {'currency': widget.currency})),
            ),
            TextField(controller: _stock, keyboardType: TextInputType.number, decoration: InputDecoration(labelText: context.t('shop_stock'))),
            if (widget.product != null)
              SwitchListTile(contentPadding: EdgeInsets.zero, title: Text(context.t('shop_on_sale')), value: _active, onChanged: (v) => setState(() { _active = v; })),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(context.t('cancel'))),
        FilledButton(onPressed: _save, child: Text(context.t('mgr_save'))),
      ],
    );
  }
}

// ---- orders to hand over ---------------------------------------------------------------

class _OrdersScreen extends StatefulWidget {
  const _OrdersScreen({required this.api, required this.venue});

  final ApiClient api;
  final ManagerVenue venue;

  @override
  State<_OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<_OrdersScreen> {
  late Future<List<ShopOrder>> _future = widget.api.managerOrders(widget.venue.id);

  Future<void> _reload() async {
    final next = widget.api.managerOrders(widget.venue.id);
    setState(() { _future = next; });
    await next.then((_) {}, onError: (Object _) {});
  }

  Future<void> _run(Future<void> Function() action) async {
    try {
      await action();
      if (!mounted) return;
      showMessage(context, context.t('mgr_saved'));
    } on ApiException catch (error) {
      if (mounted) showMessage(context, error.message);
    }
    if (mounted) await _reload();
  }

  Future<String?> _askCode() {
    final controller = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(context.t('shop_enter_code')),
        content: TextField(
          controller: controller,
          autofocus: true,
          keyboardType: TextInputType.number,
          maxLength: 6,
          decoration: InputDecoration(hintText: context.t('shop_code_hint')),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: Text(context.t('cancel'))),
          FilledButton(onPressed: () => Navigator.pop(context, controller.text.trim()), child: Text(context.t('shop_hand_over'))),
        ],
      ),
    ).whenComplete(controller.dispose);
  }

  Future<void> _open(ShopOrder order) async {
    final action = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('${order.customerName} · ${formatMoney(order.totalMinor, order.currency)}'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SelectableText(order.customerPhone),
            const SizedBox(height: 8),
            for (final i in order.items) Text('${i.quantity} × ${i.name}'),
            const SizedBox(height: 8),
            Align(alignment: AlignmentDirectional.centerStart, child: StatusChip(order.status)),
            if (order.refundNeeded) Padding(padding: const EdgeInsets.only(top: 8), child: Text(context.t('shop_refund_due'))),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: Text(context.t('mgr_close'))),
          if (order.status == 'PAID') TextButton(onPressed: () => Navigator.pop(context, 'ready'), child: Text(context.t('shop_mark_ready'))),
          if (order.status == 'PAID' || order.status == 'READY') FilledButton(onPressed: () => Navigator.pop(context, 'collect'), child: Text(context.t('shop_hand_over'))),
          if (order.status == 'PENDING_PAYMENT' || order.status == 'PAID' || order.status == 'READY')
            TextButton(
              style: TextButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
              onPressed: () => Navigator.pop(context, 'cancel'),
              child: Text(context.t('shop_cancel_order')),
            ),
        ],
      ),
    );
    if (action == null || !mounted) return;
    switch (action) {
      case 'ready':
        await _run(() => widget.api.markOrderReady(order.id));
      case 'collect':
        final code = await _askCode();
        if (code == null || !mounted) return;
        await _run(() => widget.api.collectOrder(order.id, code));
      case 'cancel':
        await _run(() => widget.api.managerCancelOrder(order.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(context.t('shop_orders'))),
      body: FutureBuilder<List<ShopOrder>>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (snapshot.hasError) return ErrorRetry(message: '${snapshot.error}', onRetry: _reload);
          final orders = snapshot.data!;
          if (orders.isEmpty) return EmptyState(icon: Icons.inventory_2_outlined, message: context.t('shop_no_orders_mgr'));
          return RefreshIndicator(
            onRefresh: _reload,
            child: ListView(
              children: [
                for (final o in orders)
                  ListTile(
                    onTap: () => _open(o),
                    title: Text('${o.customerName} · ${formatMoney(o.totalMinor, o.currency)}'),
                    subtitle: Text(o.items.map((i) => '${i.quantity} × ${i.name}').join(', '), maxLines: 2, overflow: TextOverflow.ellipsis),
                    trailing: StatusChip(o.status),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}
