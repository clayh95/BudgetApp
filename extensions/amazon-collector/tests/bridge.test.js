import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedSender, validRequest, ownsRequest, BRIDGE_PROTOCOL } from '../lib/bridge.js';
const sender = { url: 'http://localhost:4200/amazon', origin: 'http://localhost:4200', tab: { id: 17 } };
test('bridge accepts only the configured application origin and Amazon route', () => {
  assert.equal(allowedSender(sender), true);
  for (const url of [
    'https://attacker.example/amazon',
    'http://localhost:9999/amazon',
    'http://localhost:4200/transactions',
    'https://budgetapp-fcb30.web.app.attacker.example/amazon',
  ])
    assert.equal(allowedSender({ ...sender, url }), false);
  assert.equal(allowedSender({ ...sender, id: 'another-extension' }), false);
  assert.equal(allowedSender({ ...sender, tab: undefined }), false);
});
test('bridge binds each collection to its originating tab, origin, and expiry', () => {
  const record = { tabId: 17, origin: sender.origin, expiresAt: 200 };
  assert.equal(ownsRequest(record, sender, 100), true);
  assert.equal(ownsRequest(record, { ...sender, tab: { id: 18 } }, 100), false);
  assert.equal(ownsRequest(record, { url: 'https://budgetapp-fcb30.web.app/amazon', tab: { id: 17 } }, 100), false);
  assert.equal(ownsRequest(record, sender, 200), false);
});
test('bridge rejects malformed or unsupported requests', () => {
  const request = { protocol: BRIDGE_PROTOCOL, type: 'start', requestId: '12345678-1234-1234-1234-123456789012' };
  assert.equal(validRequest(request), true);
  assert.equal(validRequest({ ...request, requestId: 'x' }), false);
  assert.equal(validRequest({ ...request, type: 'execute' }), false);
  assert.equal(validRequest({ ...request, protocol: 'other' }), false);
});

test('background starts collection, returns results only to its origin tab, and clears acknowledged data', async () => {
  const session = {};
  const opened = [];
  let listener;
  globalThis.chrome = {
    action: { onClicked: { addListener() {} } },
    runtime: {
      getURL: (path) => 'chrome-extension://collector/' + path,
      onMessageExternal: {
        addListener(callback) {
          listener = callback;
        },
      },
    },
    tabs: {
      create: async (options) => {
        opened.push(options);
        return { id: 100 + opened.length };
      },
    },
    storage: {
      session: {
        get: async (key) => (key === null ? { ...session } : { [key]: session[key] }),
        set: async (values) => Object.assign(session, values),
        remove: async (keys) => {
          for (const key of [].concat(keys)) delete session[key];
        },
      },
    },
  };
  try {
    await import('../background.js');
    const request = { protocol: BRIDGE_PROTOCOL, requestId: '12345678-1234-1234-1234-123456789012' };
    const send = (type, who = sender, extra = {}) =>
      new Promise((resolve) => listener({ ...request, type, ...extra }, who, resolve));
    assert.equal((await send('start', sender, { days: 90 })).ok, false);
    assert.equal((await send('start', sender, { days: 30 })).ok, true);
    assert.equal(opened.length, 2);
    assert.equal(opened[0].url, 'https://www.amazon.com/cpe/yourpayments/transactions');
    assert.match(opened[1].url, /collector.html.*bridge=/);
    const key = 'amazonBridge:' + request.requestId;
    session[key].result = { schemaVersion: 1, payments: [], orders: [] };
    assert.equal((await send('poll', { ...sender, tab: { id: 18 } })).ok, false);
    assert.deepEqual((await send('poll')).result, session[key].result);
    assert.equal((await send('ack')).ok, true);
    assert.equal(session[key], undefined);
    assert.equal((await send('poll')).ok, false);
  } finally {
    delete globalThis.chrome;
  }
});
