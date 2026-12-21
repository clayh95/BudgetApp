// Run after npm --prefix functions run build with node --test functions/test/*.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchPostedAmazon } = require('../lib/functions/src/amazon-matching');

const january = 'monthsPK/012027/transactions';
const december = 'monthsPK/122026/transactions';

function fixture() {
  const payment = {
    date: '2026-12-31', type: 'charge', amountMinorUnits: 1200,
    automaticBankMatchEligible: true, orders: [{ orderId: 'order' }],
  };
  const bank = { status: 'Pending', amount: '-12.00', description: 'AMZN', date: '01/01/2027' };
  const records = {
    amazonPayments: { purchase: payment },
    amazonOrders: { order: { orderId: 'order', items: [{ title: 'Notebook' }] } },
    [january]: { bank },
    [december]: {},
  };
  const filters = [];
  const doc = path => {
    const id = path.split('/').pop();
    const data = () => records[path.slice(0, -id.length - 1)][id];
    return { ref: { path }, id, data, exists: !!data() };
  };
  const db = {
    doc,
    collection: path => ({
      path,
      doc: id => doc(path + '/' + id),
      where(...args) { filters.push(args); return this; },
    }),
    runTransaction: run => run({
      get({ path }) {
        const docs = Object.keys(records[path]).map(id => doc(path + '/' + id));
        return { docs, empty: !docs.length, forEach: fn => docs.forEach(fn) };
      },
      getAll: (...docs) => docs,
      update: (ref, fields) => Object.assign(ref.data(), fields),
    }),
  };
  return { db, records, filters, bank, payment };
}

test('pending becomes posted, links in both directions and stays linked on retry', async () => {
  const { db, bank, payment, filters } = fixture();
  assert.equal(await matchPostedAmazon(db, ['012027']), 0);
  assert.deepEqual(filters, [['date', '>=', '2026-12-25'], ['date', '<=', '2027-02-07']]);
  bank.status = 'Posted';
  assert.equal(await matchPostedAmazon(db, ['012027']), 1);
  assert.deepEqual(bank.amazonPaymentIds, ['purchase']);
  assert.equal(bank.amazonMatchMethod, 'automatic');
  assert.match(bank.amazonSearchText, /Notebook/);
  assert.equal(payment.linkedGroupId, 'bank');
  assert.deepEqual(payment.linkedTransactionPaths, [january + '/bank']);
  assert.equal(await matchPostedAmazon(db, ['012027']), 0);
});

test('competing candidates across a year boundary stay unlinked', async () => {
  const { db, bank, records, payment } = fixture();
  bank.status = 'Posted';
  records[december].other = { ...bank, date: '12/31/2026' };
  assert.equal(await matchPostedAmazon(db, ['012027', '122026']), 0);
  assert.equal(payment.linkedTransactionPaths, undefined);
});

test('a manual unlink prevents automatic relinking', async () => {
  const { db, bank } = fixture();
  bank.status = 'Posted';
  bank.amazonAutoMatchDisabled = true;
  assert.equal(await matchPostedAmazon(db, ['012027']), 0);
  assert.equal(bank.amazonPaymentIds, undefined);
});
