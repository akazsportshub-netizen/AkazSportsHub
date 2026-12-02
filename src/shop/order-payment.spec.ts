import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decidePaymentEvent } from './order-payment';

describe('a captured payment', () => {
  it('pays an order that is waiting for payment', () => {
    const d = decidePaymentEvent('CAPTURED', 'CREATED', 'PENDING_PAYMENT', false);
    assert.deepEqual([d.outcome, d.payment, d.orderPaid, d.refund], ['APPLIED', 'CAPTURED', true, false]);
  });
  it('is refunded when the order was cancelled, expired or already paid', () => {
    for (const order of ['CANCELLED', 'EXPIRED', 'PAID', 'READY', 'COLLECTED'] as const) {
      const d = decidePaymentEvent('CAPTURED', 'CREATED', order, false);
      assert.deepEqual([d.payment, d.orderPaid, d.refund], ['CAPTURED', false, true], order);
    }
  });
  it('keeps the money but does not fulfil the order when the amount is wrong', () => {
    const d = decidePaymentEvent('CAPTURED', 'CREATED', 'PENDING_PAYMENT', true);
    assert.deepEqual([d.payment, d.orderPaid, d.refund, d.review], ['CAPTURED', false, false, true]);
  });
  it('is ignored when delivered again', () => {
    assert.equal(decidePaymentEvent('CAPTURED', 'CAPTURED', 'PAID', false).outcome, 'STALE');
    assert.equal(decidePaymentEvent('CAPTURED', 'REFUNDED', 'CANCELLED', false).outcome, 'STALE');
  });
  it('can follow an earlier failure notification', () => {
    assert.equal(decidePaymentEvent('CAPTURED', 'FAILED', 'PENDING_PAYMENT', false).orderPaid, true);
  });
});

describe('a failed payment', () => {
  it('closes a payment that was still open', () => assert.equal(decidePaymentEvent('FAILED', 'CREATED', 'PENDING_PAYMENT', false).payment, 'FAILED'));
  it('never undoes a captured one', () => {
    const d = decidePaymentEvent('FAILED', 'CAPTURED', 'PAID', false);
    assert.deepEqual([d.outcome, d.payment], ['STALE', null]);
  });
});

describe('a refund notification', () => {
  it('completes a refund we asked for and clears what the order owes', () => {
    for (const status of ['REFUND_PENDING', 'CAPTURED'] as const) {
      const d = decidePaymentEvent('REFUNDED', status, 'CANCELLED', false);
      assert.deepEqual([d.payment, d.refundDone], ['REFUNDED', true]);
    }
  });
  it('is stale for a payment never captured or already refunded', () => {
    assert.equal(decidePaymentEvent('REFUNDED', 'CREATED', 'PENDING_PAYMENT', false).outcome, 'STALE');
    assert.equal(decidePaymentEvent('REFUNDED', 'REFUNDED', 'CANCELLED', false).outcome, 'STALE');
  });
});

describe('other notifications', () => {
  it('ignores holds and their release', () => {
    assert.equal(decidePaymentEvent('AUTHORIZED', 'CREATED', 'PENDING_PAYMENT', false).outcome, 'IGNORED');
    assert.equal(decidePaymentEvent('VOIDED', 'CREATED', 'PENDING_PAYMENT', false).outcome, 'IGNORED');
  });
  it('flags a rejected refund and puts the payment back to captured', () => {
    const d = decidePaymentEvent('ACTION_FAILED', 'REFUND_PENDING', 'CANCELLED', false);
    assert.deepEqual([d.payment, d.review], ['CAPTURED', true]);
  });
});
