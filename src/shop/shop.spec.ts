import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canMove, holdsStock, mergeCart, orderTotal, pickupCode } from './shop';

describe('mergeCart', () => {
  it('adds the quantities of a product listed twice', () => {
    assert.deepEqual(mergeCart([{ product_id: 'a', quantity: 1 }, { product_id: 'b', quantity: 2 }, { product_id: 'a', quantity: 3 }]),
      { lines: [{ product_id: 'a', quantity: 4 }, { product_id: 'b', quantity: 2 }] });
  });
  it('refuses an empty cart', () => assert.deepEqual(mergeCart([]), { problem: 'EMPTY' }));
  it('refuses zero, negative and fractional quantities', () => {
    for (const quantity of [0, -1, 1.5]) assert.deepEqual(mergeCart([{ product_id: 'a', quantity }]), { problem: 'BAD_QUANTITY' });
  });
  it('refuses more than 20 of one product, even split across lines', () => {
    assert.deepEqual(mergeCart([{ product_id: 'a', quantity: 12 }, { product_id: 'a', quantity: 9 }]), { problem: 'BAD_QUANTITY' });
    assert.ok('lines' in mergeCart([{ product_id: 'a', quantity: 20 }]));
  });
  it('refuses more than 20 different products', () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ product_id: `p${i}`, quantity: 1 }));
    assert.deepEqual(mergeCart(many), { problem: 'TOO_MANY_LINES' });
  });
});

describe('orderTotal', () => {
  it('multiplies price by quantity and adds the lines', () => {
    assert.equal(orderTotal([{ unit_price_minor: 4500, quantity: 2 }, { unit_price_minor: 12000, quantity: 1 }]), 21000);
  });
});

describe('pickupCode', () => {
  it('is always six digits', () => {
    assert.equal(pickupCode(() => 7), '000007');
    assert.equal(pickupCode(() => 999_999), '999999');
    assert.match(pickupCode(() => 123_456), /^\d{6}$/);
  });
});

describe('order status moves', () => {
  it('follows the normal path', () => {
    assert.ok(canMove('PENDING_PAYMENT', 'PAID'));
    assert.ok(canMove('PAID', 'READY'));
    assert.ok(canMove('READY', 'COLLECTED'));
  });
  it('lets a paid order be handed over directly', () => assert.ok(canMove('PAID', 'COLLECTED')));
  it('never reopens a finished order', () => {
    for (const done of ['COLLECTED', 'CANCELLED', 'EXPIRED'] as const) {
      for (const to of ['PENDING_PAYMENT', 'PAID', 'READY', 'COLLECTED', 'CANCELLED', 'EXPIRED'] as const) assert.equal(canMove(done, to), false);
    }
  });
  it('only an unpaid order can expire, and a collected one cannot be cancelled', () => {
    assert.equal(canMove('PAID', 'EXPIRED'), false);
    assert.equal(canMove('COLLECTED', 'CANCELLED'), false);
  });
  it('holds stock only while the order is live', () => {
    assert.ok(holdsStock('PENDING_PAYMENT') && holdsStock('PAID') && holdsStock('READY'));
    assert.ok(!holdsStock('COLLECTED') && !holdsStock('CANCELLED') && !holdsStock('EXPIRED'));
  });
});
