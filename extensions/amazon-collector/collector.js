import { collectPayments, collectOrders, CollectorError, localCalendarDate, observationKey } from './lib/collection.js';

const $ = (id) => document.getElementById(id);
const sessionKey = `amazonCollector:${chrome.tabs.getCurrent ? ((await chrome.tabs.getCurrent())?.id ?? 'current') : 'current'}`;
const bridgeId = new URL(location.href).searchParams.get('bridge');
let sourceTabId = Number(new URL(location.href).searchParams.get('sourceTab')) || null;
let controller = null;
let result = null;
let checkpointAvailable = true;
let running = false;
let phase = 'ready';

function render() {
  $('start').disabled = running;
  $('days').disabled = running;
  $('open-source').disabled = running;
  $('cancel').disabled = !running;
  $('clear').disabled = running;
  $('download').disabled = running || !result;
  $('payment-count').textContent = String(result?.payments.length ?? 0);
  $('order-count').textContent = String(result?.orders.length ?? 0);
  $('status').textContent = running
    ? phase === 'orders'
      ? 'Collecting order details…'
      : 'Collecting payments…'
    : result
      ? { complete: 'Collection complete', partial: 'Partial collection', cancelled: 'Collection stopped' }[
          result.status
        ] || 'Interrupted collection'
      : 'Ready';
  $('progress').textContent = running
    ? phase === 'orders'
      ? 'Reading the orders referenced by collected payments.'
      : 'Loading Amazon payment history. Keep both tabs open.'
    : result
      ? `${result.paymentCoverageComplete ? 'Payment date range collected.' : 'Payment date range is incomplete.'} ${result.orderCoverageComplete ? 'Order details collected.' : 'Some order details may be missing.'}`
      : 'Keep this collector tab open while collection runs.';
  $('message').textContent =
    result?.error?.message ||
    (!checkpointAvailable ? 'Session checkpoint unavailable. Download the result before closing this tab.' : '');
  $('errors').replaceChildren(
    ...(result?.orderErrors || []).map((error) => {
      const item = document.createElement('li');
      item.textContent = `Order …${error.orderId.slice(-4)}: ${error.message}`;
      return item;
    }),
  );
}

async function persist() {
  render();
  try {
    if (bridgeId) {
      const key = `amazonBridge:${bridgeId}`;
      const bridge = (await chrome.storage.session.get(key))[key];
      if (bridge && bridge.expiresAt > Date.now())
        await chrome.storage.session.set({
          [key]: {
            ...bridge,
            progress: { phase, payments: result?.payments.length || 0, orders: result?.orders.length || 0 },
            result: running ? null : result,
          },
        });
    }
    await chrome.storage.session.set({ [sessionKey]: { sourceTabId, result } });
  } catch {
    checkpointAvailable = false;
    render();
  }
}

async function invoke(method, ...args) {
  if (!Number.isInteger(sourceTabId))
    throw new CollectorError('SIGN_IN_REQUIRED', 'Open Amazon payments and sign in first.');
  let responses;
  try {
    responses = await chrome.scripting.executeScript({
      target: { tabId: sourceTabId },
      world: 'ISOLATED',
      func: async (name, parameters) => {
        try {
          const api = globalThis.BudgetAmazonPage;
          if (!api || typeof api[name] !== 'function')
            return { ok: false, code: 'RUN_LOST', message: 'The Amazon tab changed. Retry collection.' };
          return { ok: true, value: await api[name](...parameters) };
        } catch (error) {
          return {
            ok: false,
            code: error.code || 'SOURCE_UNAVAILABLE',
            message: error.code ? error.message : 'Amazon could not be read. Check the source tab and retry.',
          };
        }
      },
      args: [method, args],
    });
  } catch {
    throw new CollectorError(
      'SOURCE_NAVIGATED',
      'The Amazon tab is unavailable. Open its payment transactions page and retry.',
    );
  }
  const response = responses?.[0]?.result;
  if (!response?.ok)
    throw new CollectorError(response?.code || 'SOURCE_UNAVAILABLE', response?.message || 'Amazon could not be read.');
  return response.value;
}

async function addObservationFingerprints(payments) {
  return Promise.all(
    payments.map(async (payment) => {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(observationKey(payment)));
      const fingerprint = [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
      return { ...payment, observationFingerprint: fingerprint };
    }),
  );
}

$('open-source').addEventListener('click', async () => {
  const tab = await chrome.tabs.create({ url: 'https://www.amazon.com/cpe/yourpayments/transactions', active: true });
  sourceTabId = tab.id;
  await persist();
});

$('start').addEventListener('click', async () => {
  if (running) return;
  running = true;
  controller = new AbortController();
  const runId = crypto.randomUUID();
  const days = Number($('days').value);
  result = {
    schemaVersion: 1,
    runId,
    startedAt: new Date().toISOString(),
    status: 'running',
    source: 'amazon.com-wallet-dom',
    days,
    payments: [],
    orders: [],
    orderErrors: [],
    paymentCoverageComplete: false,
    orderCoverageComplete: false,
    error: null,
  };
  phase = 'payments';
  await persist();
  try {
    let tab = sourceTabId && (await chrome.tabs.get(sourceTabId));
    for (let tries = 0; tab?.status === 'loading' && tries < 40; tries++) {
      if (controller.signal.aborted) throw new CollectorError('CANCELLED', 'Collection stopped.');
      await new Promise((resolve) => setTimeout(resolve, 500));
      tab = await chrome.tabs.get(sourceTabId);
    }
    const url = tab?.url && new URL(tab.url);
    if (!url || url.origin !== 'https://www.amazon.com' || url.pathname !== '/cpe/yourpayments/transactions') {
      throw new CollectorError(
        'SIGN_IN_REQUIRED',
        'Open Amazon payments using the button above, sign in, then return here to collect.',
      );
    }
    await chrome.scripting.executeScript({
      target: { tabId: sourceTabId },
      files: ['page-runtime.js'],
      world: 'ISOLATED',
    });
    await invoke('claim', runId);
    const payments = await collectPayments(
      { read: () => invoke('snapshot', runId), advance: (count) => invoke('loadMore', runId, count) },
      {
        days,
        today: localCalendarDate(),
        signal: controller.signal,
        onProgress: async (progress) => {
          result.payments = await addObservationFingerprints(progress.payments);
          result.pages = progress.pages;
          await persist();
        },
      },
    );
    result.payments = await addObservationFingerprints(payments.payments);
    result.since = payments.since;
    result.today = payments.today;
    result.pages = payments.pages;
    result.paymentCoverageComplete = payments.paymentCoverageComplete;
    result.stopReason = payments.stopReason;
    result.error = payments.error;
    phase = 'orders';
    await persist();
    const orders = await collectOrders(
      result.payments,
      { readOrder: (orderId) => invoke('fetchOrder', runId, orderId) },
      {
        signal: controller.signal,
        onProgress: async (progress) => {
          result.orders = progress.orders;
          result.orderErrors = [...progress.errors];
          await persist();
        },
      },
    );
    result.orders = orders.orders;
    result.orderErrors = orders.errors;
    result.orderCoverageComplete = orders.orderCoverageComplete;
    result.status = controller.signal.aborted
      ? 'cancelled'
      : payments.paymentCoverageComplete && orders.orderCoverageComplete
        ? 'complete'
        : 'partial';
    if (!result.error && !orders.orderCoverageComplete)
      result.error = {
        code: 'ORDER_DETAILS_PARTIAL',
        message: 'Some order details could not be collected. Successful records have been kept.',
      };
  } catch (error) {
    result.status = controller.signal.aborted ? 'cancelled' : 'partial';
    result.error = {
      code: error.code || 'SOURCE_UNAVAILABLE',
      message:
        error instanceof CollectorError
          ? error.message
          : 'Collection was interrupted. Successful records have been kept.',
    };
  } finally {
    await invoke('release', runId).catch(() => {});
    result.finishedAt = new Date().toISOString();
    running = false;
    phase = 'ready';
    await persist();
  }
});

$('cancel').addEventListener('click', () => {
  controller?.abort();
  if (result?.runId) void invoke('cancel', result.runId).catch(() => {});
  $('message').textContent = 'Stopping collection…';
});

$('download').addEventListener('click', () => {
  if (!result || running) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `budgetapp-amazon-${result.startedAt.slice(0, 10)}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

$('clear').addEventListener('click', async () => {
  result = null;
  await chrome.storage.session.remove(sessionKey);
  render();
});

try {
  const saved = (await chrome.storage.session.get(sessionKey))[sessionKey];
  if (saved) {
    sourceTabId = saved.sourceTabId ?? sourceTabId;
    result = saved.result;
    if (result?.status === 'running') {
      result.status = 'partial';
      result.error = {
        code: 'INTERRUPTED',
        message: 'The collector tab was reloaded. Download partial results or retry collection.',
      };
      // Release a still-live source lease before the user retries in this collector tab.
      await invoke('cancel', result.runId).catch(() => {});
    }
  }
} catch {
  checkpointAvailable = false;
}
render();

if (bridgeId && !result) {
  const bridge = (await chrome.storage.session.get(`amazonBridge:${bridgeId}`))[`amazonBridge:${bridgeId}`];
  if (bridge && bridge.expiresAt > Date.now()) {
    $('days').value = String(bridge.days);
    $('start').click();
  }
}
