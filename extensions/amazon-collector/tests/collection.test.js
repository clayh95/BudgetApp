import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectPayments, collectOrders, CollectorError, cutoffDate, mergeSnapshot } from '../lib/collection.js';
const payment = (date, overrides = {}) => ({
  marketplace: 'amazon.com',
  dateSource: 'wallet',
  date,
  type: 'charge',
  currency: 'USD',
  amountMinorUnits: 1499,
  status: 'completed',
  instrumentKind: 'card',
  instrumentName: 'Visa',
  lastFour: '0001',
  orders: [{ orderId: '111-0000000-0000001' }],
  ...overrides,
});
function pages(snapshots) {
  let index = 0;
  return {
    read: async () => snapshots[index],
    advance: async () => {
      index++;
    },
    get reads() {
      return index + 1;
    },
  };
}
const snapshot = (payments, endOfHistory = false) => ({ payments, rowCount: payments.length, endOfHistory });
const options = { today: '2026-12-18', days: 90 };

test('90-day window includes today and the preceding 89 calendar dates, including leap boundaries', () => {
  assert.equal(cutoffDate('2026-12-18', 90), '2026-09-20');
  assert.equal(cutoffDate('2024-03-01', 3), '2024-02-28');
  assert.throws(() => cutoffDate('2026-02-31', 90));
  assert.throws(() => cutoffDate('2026-12-18', 0));
});

test('crosses load boundaries and retains all cutoff-day payments before stopping', async () => {
  const a = payment('2026-12-18'),
    b = payment('2026-09-20'),
    c = payment('2026-09-20', { amountMinorUnits: 2999 });
  const adapter = pages([snapshot([a, b]), snapshot([a, b, c, payment('2026-09-19')])]);
  const result = await collectPayments(adapter, options);
  assert.equal(result.status, 'complete');
  assert.equal(result.stopReason, 'date-boundary');
  assert.equal(result.payments.length, 3);
  assert.equal(adapter.reads, 2);
});

test('preserves multiplicity for identical payments across cumulative loads', async () => {
  const p = payment('2026-12-18');
  const result = await collectPayments(pages([snapshot([p]), snapshot([p, p, payment('2026-09-19')])]), options);
  assert.equal(result.payments.length, 2);
  assert.deepEqual(
    result.payments.map((p) => p.occurrence),
    [0, 1],
  );
  assert.equal(mergeSnapshot(mergeSnapshot(new Map(), [p, p]), [p, p]).size, 2);
});

test('same amount on different orders and instruments remains separate', async () => {
  const p = payment('2026-12-18');
  const otherOrder = payment('2026-12-18', { orders: [{ orderId: '111-0000000-0000002' }] });
  const otherCard = payment('2026-12-18', { lastFour: '0002' });
  const result = await collectPayments(pages([snapshot([p, otherOrder, otherCard], true)]), options);
  assert.equal(result.payments.length, 3);
});

test('excludes pending observations rather than persisting an identity that changes when posted', async () => {
  const result = await collectPayments(
    pages([snapshot([payment('2026-12-18', { status: 'pending' }), payment('2026-12-17')], true)]),
    options,
  );
  assert.equal(result.payments.length, 1);
  assert.equal(result.payments[0].status, 'completed');
});

test('a timeout is partial and retains successful payments', async () => {
  const result = await collectPayments(
    {
      read: async () => snapshot([payment('2026-12-18')]),
      advance: async () => {
        throw new CollectorError('PAGINATION_STALLED', 'No more rows loaded.');
      },
    },
    options,
  );
  assert.equal(result.status, 'partial');
  assert.equal(result.paymentCoverageComplete, false);
  assert.equal(result.payments.length, 1);
});

test('no growth cannot masquerade as end-of-history', async () => {
  const s = snapshot([payment('2026-12-18')]);
  const result = await collectPayments(pages([s, s]), options);
  assert.equal(result.stopReason, 'PAGINATION_STALLED');
  assert.equal(result.status, 'partial');
});

test('changing or replacing a cumulative list preserves previous records and stops', async () => {
  const p = payment('2026-12-18');
  const result = await collectPayments(
    pages([snapshot([p]), snapshot([payment('2026-12-17'), payment('2026-12-16')])]),
    options,
  );
  assert.equal(result.stopReason, 'LIST_REPLACED');
  assert.equal(result.payments[0].date, p.date);
});

test('unordered dates do not stop at an apparent date boundary', async () => {
  const p = [payment('2026-12-18'), payment('2026-08-01'), payment('2026-12-17'), payment('2026-09-19')];
  const result = await collectPayments(pages([snapshot(p), snapshot([...p, payment('2026-07-01')], true)]), options);
  assert.equal(result.pages, 2);
  assert.equal(result.stopReason, 'end-of-history');
  assert.equal(result.payments.length, 2);
});

test('only a verified empty history is complete', async () => {
  const empty = await collectPayments(pages([snapshot([], true)]), options);
  const unready = await collectPayments(pages([snapshot([])]), options);
  assert.equal(empty.status, 'complete');
  assert.equal(unready.status, 'partial');
});

test('cancellation after a checkpoint retains that checkpoint and stops further loads', async () => {
  const controller = new AbortController();
  let advances = 0;
  const result = await collectPayments(
    {
      read: async () => snapshot([payment('2026-12-18')]),
      advance: async () => {
        advances++;
      },
    },
    { ...options, signal: controller.signal, onProgress: async () => controller.abort() },
  );
  assert.equal(result.status, 'cancelled');
  assert.equal(result.payments.length, 1);
  assert.equal(advances, 0);
});

test('unknown browser exceptions do not leak URLs or tokens into exports', async () => {
  const result = await collectPayments(
    {
      read: async () => {
        throw new Error('https://example.invalid/?token=PRIVATE');
      },
    },
    options,
  );
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('page limit produces partial coverage', async () => {
  const result = await collectPayments(pages([snapshot([payment('2026-12-18')])]), { ...options, maxPages: 1 });
  assert.equal(result.status, 'partial');
  assert.equal(result.stopReason, 'PAGE_LIMIT');
});

test('fetches one order per referenced ID and keeps successful orders on partial failure', async () => {
  let calls = 0;
  const payments = [
    payment('2026-12-18'),
    payment('2026-12-17'),
    payment('2026-12-16', { orders: [{ orderId: '111-0000000-0000002' }] }),
  ];
  const result = await collectOrders(payments, {
    readOrder: async (id) => {
      calls++;
      if (id.endsWith('2')) throw new CollectorError('ORDER_UNAVAILABLE', 'Unavailable.');
      return { orderId: id, items: [] };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.orders.length, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(result.orderCoverageComplete, false);
});

test('a sign-in interruption stops order requests and preserves earlier details', async () => {
  let calls = 0;
  const payments = [1, 2, 3].map((n) => payment('2026-12-18', { orders: [{ orderId: `111-0000000-000000${n}` }] }));
  const result = await collectOrders(payments, {
    readOrder: async (id) => {
      calls++;
      if (calls === 2) throw new CollectorError('SIGN_IN_REQUIRED', 'Sign in.');
      return { orderId: id };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.orders.length, 1);
  assert.equal(result.orderCoverageComplete, false);
});

test('wrong-order responses never attach details to a payment', async () => {
  const result = await collectOrders([payment('2026-12-18')], {
    readOrder: async () => ({ orderId: '111-0000000-0000002' }),
  });
  assert.equal(result.orders.length, 0);
  assert.equal(result.errors[0].code, 'WRONG_ORDER');
});
