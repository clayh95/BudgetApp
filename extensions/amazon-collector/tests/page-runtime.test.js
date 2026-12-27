import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
const runtime = readFileSync(new URL('../page-runtime.js', import.meta.url), 'utf8');
const orderId = '111-0000000-0000001';
function row({
  date = 'Dec 18, 2026',
  amount = '-$14.99',
  status = 'Charged',
  id = orderId,
  method = 'Visa',
  lastFour = '0001',
} = {}) {
  return `<a data-testid="transaction-link"><span data-testid="text">${date}</span><span data-testid="text">·</span><span data-testid="text">AMZN Mktp US</span><span data-testid="method-details-name">${method}</span>${lastFour ? `<span data-testid="method-details-number">${lastFour}</span>` : ''}<div data-testid="text">Order #${id}</div><div data-testid="text">${amount}</div><div data-testid="text">${status}</div></a>`;
}
function context(html) {
  const dom = new JSDOM(html, {
    url: 'https://www.amazon.com/cpe/yourpayments/transactions',
    runScripts: 'outside-only',
    virtualConsole: new VirtualConsole(),
  });
  dom.window.eval(runtime);
  return { dom, api: dom.window.BudgetAmazonPage, doc: dom.window.document };
}
const orderHtml = () =>
  `<div id="orderDetails"><div data-component="orderId">${orderId}</div><div data-component="orderDate">December 3, 2026</div><div data-component="shipmentsLeftGrid"><div data-component="shipmentStatus">Refunded</div><div class="a-fixed-left-grid"><div data-component="itemTitle"><a href="/dp/B000000001">Test item</a></div><div data-component="unitPrice"><span class="a-offscreen">$14.99</span><span>$14.99</span></div><div data-component="quantity"></div></div></div><div data-component="chargeSummary"><div class="od-line-item-row"><div class="od-line-item-row-label">Grand Total:</div><div class="od-line-item-row-content">$14.99</div></div></div></div>`;

test('reads charges/refunds, skips pending and declined, preserves identical rows', () => {
  const { dom, api, doc } = context(
    row() +
      row() +
      row({ status: 'Refunded', amount: '+$14.99' }) +
      row({ status: 'Pending' }) +
      row({ status: 'Declined' }),
  );
  const result = api.parsePayments(doc);
  assert.equal(result.payments.length, 3);
  assert.equal(result.skippedPending, 1);
  assert.equal(result.skippedDeclined, 1);
  assert.deepEqual(
    [...result.payments].map((p) => p.amountMinorUnits),
    [1499, 1499, 1499],
  );
  assert.equal(result.endOfHistory, false);
  dom.window.close();
});

test('gift card rows need no card number and are never eligible for automatic bank matching', () => {
  const { dom, api, doc } = context(row({ method: 'Amazon Gift Card', lastFour: null }));
  const p = api.parsePayments(doc).payments[0];
  assert.equal(p.lastFour, null);
  assert.equal(p.instrumentKind, 'gift-card');
  assert.equal(p.automaticBankMatchEligible, false);
  dom.window.close();
});

test('page tokens and unrelated address fields never enter the returned payment data', () => {
  const { dom, api, doc } = context(
    row() + '<script id="__NEXT_DATA__">{"token":"PRIVATE_TOKEN"}</script><div>PRIVATE_ADDRESS</div>',
  );
  const output = JSON.stringify(api.parsePayments(doc));
  assert.ok(!output.includes('PRIVATE_'));
  dom.window.close();
});

test('initial hasMore=false cannot mark an expanded list complete', () => {
  const initial =
    '<script id="__NEXT_DATA__">' +
    JSON.stringify({
      props: {
        pageProps: {
          state: {
            transactionResponseState: {
              hasMore: false,
              isDataReady: true,
              visibleTransactionResponse: { transactionList: [{}] },
            },
          },
        },
      },
    }) +
    '</script>';
  const { dom, api, doc } = context(row() + initial);
  assert.equal(api.parsePayments(doc).endOfHistory, true);
  doc.body.insertAdjacentHTML('beforeend', row());
  assert.equal(api.parsePayments(doc).endOfHistory, false);
  dom.window.close();
});

test('sign-in/challenge pages produce explicit source gates', () => {
  for (const [html, code] of [
    ['<input id="ap_password">', 'SIGN_IN_REQUIRED'],
    ['<input id="captchacharacters">', 'CHALLENGE_REQUIRED'],
  ]) {
    const { dom, api, doc } = context(html);
    assert.throws(
      () => api.parsePayments(doc),
      (error) => error.code === code,
    );
    dom.window.close();
  }
});

test('unexpected payment signs and dates fail rather than silently omit rows', () => {
  for (const html of [row({ amount: '+$14.99' }), row({ date: 'Feb 31, 2026' })]) {
    const { dom, api, doc } = context(html);
    assert.throws(
      () => api.parsePayments(doc),
      (error) => error.code === 'SOURCE_CHANGED',
    );
    dom.window.close();
  }
});

test('reads one accessible unit price, unknown quantity and refund context', () => {
  const { dom, api, doc } = context(orderHtml());
  const order = api.parseOrder(doc, orderId);
  assert.equal(order.items[0].quantity, null);
  assert.equal(order.items[0].unitPriceMinorUnits, 1499);
  assert.equal(order.items[0].refundStatus, 'refunded');
  assert.equal(order.summary.total, 1499);
  dom.window.close();
});

test('rejects a different order identity and non-Amazon product destination', () => {
  const { dom, api, doc } = context(orderHtml());
  assert.throws(
    () => api.parseOrder(doc, '111-0000000-0000002'),
    (e) => e.code === 'WRONG_ORDER',
  );
  doc.querySelector('[data-component="itemTitle"] a').href = 'https://example.invalid/';
  assert.throws(() => api.parseOrder(doc, orderId));
  dom.window.close();
});

test('two collectors cannot scroll the same source tab concurrently', () => {
  const { dom, api } = context(row());
  api.claim('first');
  assert.throws(
    () => api.claim('second'),
    (e) => e.code === 'RUN_BUSY',
  );
  api.release('first');
  api.claim('second');
  api.cancel('second');
  assert.throws(
    () => api.snapshot('second'),
    (e) => e.code === 'CANCELLED',
  );
  dom.window.close();
});

test('load-more waits for actual DOM growth', async () => {
  const { dom, api, doc } = context(`<div>${row()}<button>Load more transactions</button></div>`);
  api.claim('run');
  doc
    .querySelector('button')
    .addEventListener('click', () =>
      doc.querySelector('div').insertAdjacentHTML('beforeend', row({ date: 'Dec 17, 2026' })),
    );
  await api.loadMore('run', 1, 500);
  assert.equal(api.snapshot('run').rowCount, 2);
  dom.window.close();
});

test('stalled scroll throws instead of returning success', async () => {
  const { dom, api } = context(row());
  api.claim('run');
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.scrollTo = () => {};
  await assert.rejects(api.loadMore('run', 1, 10), (error) => error.code === 'PAGINATION_STALLED');
  dom.window.close();
});

test('order fetch uses same-origin session and returns parsed data without HTML', async () => {
  const { dom, api } = context(row());
  api.claim('run');
  let options;
  dom.window.fetch = async (url, opts) => {
    options = opts;
    return { url, ok: true, text: async () => orderHtml() };
  };
  const order = await api.fetchOrder('run', orderId);
  assert.equal(options.credentials, 'same-origin');
  assert.equal(order.orderId, orderId);
  assert.equal(order.html, undefined);
  dom.window.close();
});

const captureRoot = new URL('../../../.scratch/amazon-transaction-context/', import.meta.url);
const captureFile = (file) => new URL(file, captureRoot);
const hasCaptures =
  existsSync(captureFile('amazon-payments-expanded.html')) && existsSync(captureFile('amazon-order-details.html'));
test(
  'optional private saved-source regression: 40 rendered rows, 38 completed payments, six priced order items',
  { skip: !hasCaptures },
  () => {
    const { dom, api, doc } = context(readFileSync(captureFile('amazon-payments-expanded.html'), 'utf8'));
    const result = api.parsePayments(doc);
    assert.equal(result.rowCount, 40);
    assert.equal(result.payments.length, 38);
    assert.equal(result.skippedPending, 2);
    dom.window.close();
    const orderContext = context(readFileSync(captureFile('amazon-order-details.html'), 'utf8'));
    const id = orderContext.doc.querySelector('[data-component="orderId"]').textContent.match(/\d{3}-\d{7}-\d{7}/)[0];
    const order = orderContext.api.parseOrder(orderContext.doc, id);
    assert.equal(order.items.length, 6);
    assert.ok(order.items.every((i) => i.unitPriceMinorUnits !== null && i.quantity === null));
    orderContext.dom.window.close();
  },
);

test('manifest limits access to Amazon and requires no cookie, debugger or remote script privileges', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.host_permissions, ['https://www.amazon.com/*']);
  assert.deepEqual(manifest.permissions, ['scripting', 'storage']);
  assert.deepEqual(manifest.externally_connectable.matches, [
    'http://localhost/*',
    'http://127.0.0.1/*',
    'https://budgetapp-fcb30.web.app/*',
    'https://budgetapp-fcb30.firebaseapp.com/*',
  ]);
  assert.equal(manifest.web_accessible_resources, undefined);
});

test('combined and separate masked methods yield identical charges and refunds', () => {
  for (const details of [{}, { status: 'Refunded', amount: '+$14.99' }]) {
    const { dom, api, doc } = context(row(details) + row({ ...details, method: 'Visa •••• 0001', lastFour: null }));
    const [separate, combined] = api.parsePayments(doc).payments;
    assert.deepEqual(combined, separate);
    assert.equal(combined.instrumentKind, 'card');
    assert.equal(combined.instrumentName, 'Visa');
    assert.equal(combined.lastFour, '0001');
    dom.window.close();
  }
});

test('unrecognized methods stay unknown and conflicting digits stop extraction', () => {
  const { dom, api, doc } = context(row({ method: 'Unspecified', lastFour: null }));
  assert.equal(api.parsePayments(doc).payments[0].instrumentKind, 'unknown');
  doc.body.innerHTML = row({ method: 'Visa •••• 0002' });
  assert.throws(() => api.parsePayments(doc), /masked payment method/);
  dom.window.close();
});
