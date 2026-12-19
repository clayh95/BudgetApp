import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { localCalendarDate } from '../lib/collection.js';
const html = readFileSync(new URL('../collector.html', import.meta.url), 'utf8');
const orderId = '111-0000000-0000001';
const payment = {
  marketplace: 'amazon.com',
  currency: 'USD',
  dateSource: 'wallet',
  date: localCalendarDate(),
  type: 'charge',
  status: 'completed',
  amountMinorUnits: 1499,
  instrumentKind: 'card',
  instrumentName: 'Visa',
  lastFour: '0001',
  orders: [{ orderId }],
  sourcePaymentId: null,
};
async function waitUntil(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Collector UI did not reach the expected state');
}
async function setup(name, source = {}) {
  const dom = new JSDOM(html, { url: 'chrome-extension://collector/collector.html?sourceTab=7' });
  const store = {};
  const calls = [];
  const api = {
    claim: async () => {},
    release: async () => {},
    cancel: async () => {},
    snapshot: async () => ({ rowCount: 1, payments: [payment], endOfHistory: true }),
    fetchOrder: async (_runId, id) => ({ orderId: id, items: [{ title: 'Sample item' }] }),
    ...source,
  };
  const chrome = {
    tabs: {
      getCurrent: async () => ({ id: 100 }),
      get: async () => ({ id: 7, url: 'https://www.amazon.com/cpe/yourpayments/transactions' }),
      create: async () => ({ id: 7 }),
    },
    storage: {
      session: {
        get: async (key) => ({ [key]: store[key] }),
        set: async (values) => Object.assign(store, structuredClone(values)),
        remove: async (key) => {
          delete store[key];
        },
      },
    },
    scripting: {
      executeScript: async (request) => {
        if (request.files) return [];
        const [method, args] = request.args;
        calls.push(method);
        try {
          return [{ result: { ok: true, value: await api[method](...args) } }];
        } catch (error) {
          return [{ result: { ok: false, code: error.code, message: error.message } }];
        }
      },
    },
  };
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  globalThis.chrome = chrome;
  await import(`../collector.js?case=${name}`);
  return {
    dom,
    store,
    calls,
    doc: dom.window.document,
    cleanup() {
      dom.window.close();
      delete globalThis.document;
      delete globalThis.location;
      delete globalThis.chrome;
    },
  };
}

test('collector UI drives the paging/order adapters and checkpoints an exportable result', async () => {
  const ctx = await setup('success');
  try {
    ctx.doc.getElementById('start').click();
    await waitUntil(() => ctx.doc.getElementById('status').textContent === 'Collection complete');
    const result = ctx.store['amazonCollector:100'].result;
    assert.equal(result.payments.length, 1);
    assert.equal(result.orders.length, 1);
    assert.equal(result.paymentCoverageComplete, true);
    assert.equal(result.orderCoverageComplete, true);
    assert.match(result.payments[0].observationFingerprint, /^[a-f0-9]{64}$/);
    assert.equal(ctx.doc.getElementById('download').disabled, false);
    assert.ok(ctx.calls.includes('claim'));
    assert.ok(ctx.calls.includes('release'));
  } finally {
    ctx.cleanup();
  }
});

test('collector UI cancellation stops a blocked read and releases the source tab', async () => {
  let finishRead;
  const ctx = await setup('cancel', {
    snapshot: async () =>
      new Promise((resolve) => {
        finishRead = resolve;
      }),
  });
  try {
    ctx.doc.getElementById('start').click();
    await waitUntil(() => !!finishRead);
    ctx.doc.getElementById('cancel').click();
    finishRead({ rowCount: 1, payments: [payment], endOfHistory: true });
    await waitUntil(() => ctx.doc.getElementById('status').textContent === 'Collection stopped');
    assert.equal(ctx.store['amazonCollector:100'].result.status, 'cancelled');
    assert.ok(!ctx.calls.includes('fetchOrder'));
    assert.ok(ctx.calls.includes('release'));
  } finally {
    ctx.cleanup();
  }
});
