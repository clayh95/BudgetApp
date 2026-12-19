import { allowedSender, validRequest, ownsRequest, BRIDGE_PROTOCOL } from './lib/bridge.js';

chrome.action.onClicked.addListener(async (tab) => {
  const url = new URL(chrome.runtime.getURL('collector.html'));
  if (tab.id && tab.url?.startsWith('https://www.amazon.com/')) {
    url.searchParams.set('sourceTab', String(tab.id));
  }
  await chrome.tabs.create({ url: url.href });
});

// Purchase data is returned only to the originating BudgetApp tab and its one-time request.
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  void handleExternal(message, sender).then(sendResponse, () =>
    sendResponse({ ok: false, error: 'The collector could not complete this request.' }),
  );
  return true;
});

async function handleExternal(message, sender) {
  if (!allowedSender(sender) || !validRequest(message))
    return { ok: false, error: 'This page cannot connect to the collector.' };
  if (message.type === 'probe') return { ok: true, protocol: BRIDGE_PROTOCOL, requestId: message.requestId };
  const key = `amazonBridge:${message.requestId}`;
  const stored = (await chrome.storage.session.get(key))[key];
  if (message.type === 'start') {
    const session = await chrome.storage.session.get(null);
    const expired = Object.keys(session).filter(
      (key) => key.startsWith('amazonBridge:') && session[key].expiresAt <= Date.now(),
    );
    if (expired.length) await chrome.storage.session.remove(expired);
    if (stored) return { ok: false, error: 'This request has already been used.' };
    if (![90, 180, 365].includes(message.days)) return { ok: false, error: 'Unsupported collection range.' };
    await chrome.storage.session.set({
      [key]: {
        origin: new URL(sender.url).origin,
        tabId: sender.tab.id,
        expiresAt: Date.now() + 60 * 60 * 1000,
        days: message.days,
        progress: null,
        result: null,
      },
    });
    const source = await chrome.tabs.create({
      url: 'https://www.amazon.com/cpe/yourpayments/transactions',
      active: false,
    });
    const url = new URL(chrome.runtime.getURL('collector.html'));
    url.searchParams.set('sourceTab', String(source.id));
    url.searchParams.set('bridge', message.requestId);
    await chrome.tabs.create({ url: url.href });
    return { ok: true, requestId: message.requestId };
  }
  if (!ownsRequest(stored, sender))
    return { ok: false, error: 'This collection request expired or belongs to another tab.' };
  if (message.type === 'ack') {
    await chrome.storage.session.remove(key);
    return { ok: true, requestId: message.requestId };
  }
  return { ok: true, requestId: message.requestId, progress: stored.progress, result: stored.result };
}
